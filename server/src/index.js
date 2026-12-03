import 'dotenv/config';
import express from 'express'; import mongoose from 'mongoose'; import bcrypt from 'bcryptjs'; import jwt from 'jsonwebtoken'; import cookieParser from 'cookie-parser'; import cors from 'cors'; import helmet from 'helmet'; import rateLimit from 'express-rate-limit'; import crypto from 'crypto'; import path from 'path'; import { fileURLToPath } from 'url';
import { User, Bug, TestCase, Feedback, Certificate } from './models.js';
import { modules as courseModules, theory as courseTheory, completedIds } from './curriculum.js';
import { createBugWorkbook } from './bug-export.js';
import { certificateProgress } from './certificate-eligibility.js';
import { OAuth2Client } from 'google-auth-library';
const googleClient = new OAuth2Client();
const isMaintenance = process.env.IS_MAINTAIN?.trim().toLowerCase() === 'true';
if (!isMaintenance && (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32)) { console.error('Set JWT_SECRET to at least 32 characters'); process.exit(1) }
const app = express(); app.disable('x-powered-by'); app.use(helmet({ contentSecurityPolicy: false, crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' } })); app.use(cors({ origin: process.env.CLIENT_ORIGIN || 'http://localhost:5173', credentials: true })); app.use(express.json({ limit: '1mb' })); app.use(cookieParser());
if (isMaintenance) {
  const maintenancePage = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../client/public/maintenance.html');
  app.use('/api', (req, res) => res.set('Cache-Control', 'no-store').status(503).json({ message: 'The site is undergoing maintenance. Please try again soon.', maintenance: true }));
  app.use((req, res) => res.set('Cache-Control', 'no-store').status(503).sendFile(maintenancePage));
}
const api = express.Router(); app.use('/api', api);
const asyncHandler = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
function safeUser(u) { return { _id: u._id, name: u.name, email: u.email, role: u.role, learnerRole: u.learnerRole, disabled: u.disabled, device: u.device, os: u.os, devices: u.devices, completedModules: completedIds(u), createdAt: u.createdAt } }
function token(u) { return jwt.sign({ sub: String(u._id), role: u.role }, process.env.JWT_SECRET, { expiresIn: '2d' }) }
function setSession(res, u) { res.cookie('gqa_session', token(u), { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax', maxAge: 2 * 86400000 }); }
const auth = asyncHandler(async (req, res, next) => { const raw = req.cookies.gqa_session; if (!raw) return res.status(401).json({ message: 'Please sign in' }); let payload; try { payload = jwt.verify(raw, process.env.JWT_SECRET) } catch { return res.status(401).json({ message: 'Session expired' }) } const user = await User.findById(payload.sub); if (!user || user.disabled) return res.status(401).json({ message: 'Account disabled or unavailable' }); req.user = user; next() });
const admin = (req, res, next) => req.user.role === 'admin' ? next() : res.status(403).json({ message: 'Admin access required' });
const limiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: 'draft-7', legacyHeaders: false });
const clean = (s, max = 5000) => String(s ?? '').trim().slice(0, max);
function cleanDevices(items) { if (!Array.isArray(items) || !items.length || items.length > 20) return null; const devices = items.map(d => ({ platform: clean(d?.platform, 30), device: clean(d?.device, 200), os: clean(d?.os, 100), cpu: clean(d?.cpu, 200), gpu: clean(d?.gpu, 200), graphics: clean(d?.graphics, 100), result: clean(d?.result, 30) })); return devices.every(d => ['Android', 'PC', 'Other'].includes(d.platform) && d.device && d.os && (!d.result || ['Reproduced', 'Not reproduced', 'Not tested'].includes(d.result))) ? devices : null; }

api.post('/auth/register', limiter, asyncHandler(async (req, res) => { let { name, email, password, learnerRole } = req.body; name = clean(name, 80); email = clean(email, 200).toLowerCase(); if (!name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || typeof password !== 'string' || password.length < 8 || password.length > 128) return res.status(400).json({ message: 'Valid name, email and password (8-128 characters) required' }); if (await User.exists({ email })) return res.status(409).json({ message: 'Email already registered' }); const u = await User.create({ name, email, passwordHash: await bcrypt.hash(password, 12), learnerRole: ['Student', 'Aspiring Tester', 'Working Professional'].includes(learnerRole) ? learnerRole : 'Student' }); setSession(res, u); res.status(201).json({ user: safeUser(u) }) }));
api.post('/auth/login', limiter, asyncHandler(async (req, res) => { const u = await User.findOne({ email: clean(req.body.email, 200).toLowerCase() }).select('+passwordHash'); if (!u || u.disabled || !u.passwordHash || !await bcrypt.compare(String(req.body.password || ''), u.passwordHash)) return res.status(401).json({ message: 'Invalid credentials' }); setSession(res, u); res.json({ user: safeUser(u) }) }));
api.post('/auth/admin/login', limiter, asyncHandler(async (req, res) => { const u = await User.findOne({ email: clean(req.body.email, 200).toLowerCase(), role: 'admin' }).select('+passwordHash'); if (!u || u.disabled || !u.passwordHash || !await bcrypt.compare(String(req.body.password || ''), u.passwordHash)) return res.status(401).json({ message: 'Invalid administrator credentials' }); setSession(res, u); res.json({ user: safeUser(u) }) }));
api.get('/auth/google/config', (req, res) => res.json({ clientId: process.env.GOOGLE_CLIENT_ID?.trim() || null }));
api.post('/auth/google', limiter, asyncHandler(async (req, res) => {
  const clientId = process.env.GOOGLE_CLIENT_ID?.trim();
  if (!clientId) return res.status(503).json({ message: 'Google sign-in is not configured' });
  if (typeof req.body?.credential !== 'string' || !req.body.credential || req.body.credential.length > 16384) return res.status(400).json({ message: 'Google credential required' });
  let payload;
  try { payload = (await googleClient.verifyIdToken({ idToken: req.body.credential, audience: clientId })).getPayload() }
  catch { return res.status(401).json({ message: 'Invalid Google credential' }) }
  const email = clean(payload?.email, 200).toLowerCase();
  if (!payload?.sub || payload.email_verified !== true || !email || email !== payload.email.trim().toLowerCase()) return res.status(401).json({ message: 'A verified Google email is required' });
  let u = await User.findOne({ googleId: payload.sub });
  if (!u) {
    if (await User.exists({ email })) return res.status(409).json({ message: 'An account already exists with this email. Please use your existing sign-in method.' });
    try { u = await User.create({ googleId: payload.sub, email, name: clean(payload.name, 80) || email }) }
    catch (err) { if (err.code === 11000) return res.status(409).json({ message: 'Account already exists. Please try signing in again.' }); throw err }
  }
  if (u.disabled || u.role !== 'learner') return res.status(403).json({ message: 'Account disabled or unavailable' });
  setSession(res, u); res.json({ user: safeUser(u) });
}));
api.post('/auth/logout', (req, res) => { res.clearCookie('gqa_session', { sameSite: 'lax', secure: process.env.NODE_ENV === 'production' }); res.json({ ok: true }) });
api.get('/auth/me', auth, (req, res) => res.json({ user: safeUser(req.user) }));
api.patch('/auth/me', auth, asyncHandler(async (req, res) => { if (req.body.name !== undefined) { const name = clean(req.body.name, 80); if (!name) return res.status(400).json({ message: 'Name required' }); req.user.name = name } if (['Student', 'Aspiring Tester', 'Working Professional'].includes(req.body.learnerRole)) req.user.learnerRole = req.body.learnerRole; if (req.body.devices !== undefined) { const devices = cleanDevices(req.body.devices); if (!devices) return res.status(400).json({ message: 'Each device needs a platform, model and OS version' }); req.user.devices = devices; req.user.device = devices[0].device; req.user.os = devices[0].os } if (req.body.device !== undefined || req.body.os !== undefined) { const device = clean(req.body.device, 200), os = clean(req.body.os, 100); if (!device || !os) return res.status(400).json({ message: 'Device model and Android version required' }); req.user.device = device; req.user.os = os } await req.user.save(); res.json({ user: safeUser(req.user) }) }));
api.get('/modules', auth, (req, res) => res.json(courseModules));
api.get('/theory', auth, (req, res) => res.json(courseTheory));
api.get('/dashboard', auth, asyncHandler(async (req, res) => { const [bugs, validBugs, cases, certificate] = await Promise.all([Bug.countDocuments({ user: req.user._id }), Bug.countDocuments({ user: req.user._id, status: 'reviewed' }), TestCase.countDocuments({ user: req.user._id }), Certificate.findOne({ user: req.user._id }).select('code issuedAt fileName remarks recipientName')]); const progress = certificateProgress(req.user, courseModules, validBugs); res.json({ modules: courseModules.length, ...progress, bugs, cases, certificate }) }));
api.post('/modules/:id/complete', auth, asyncHandler(async (req, res) => { const m = courseModules.find(item => item._id === req.params.id); if (!m) return res.status(404).json({ message: 'Module unavailable' }); await User.findByIdAndUpdate(req.user._id, { $addToSet: { completedCourseModules: m.legacyId } }); res.json({ ok: true }) }));
const bugFields = ['title', 'category', 'description', 'device', 'severity', 'priority', 'steps', 'expected', 'actual', 'appName', 'build', 'os', 'frequency', 'preconditions', 'impact', 'media', 'notes']; const caseFields = ['feature', 'objective', 'preconditions', 'steps', 'expected', 'result'];
function pick(body, fields) { return Object.fromEntries(fields.filter(k => body[k] !== undefined).map(k => [k, clean(body[k])])) }
function crud(resource, fields, required) { api.get('/' + resource, auth, asyncHandler(async (req, res) => res.json(await (resource === 'bugs' ? Bug : TestCase).find({ user: req.user._id }).sort({ createdAt: -1 })))); api.post('/' + resource, auth, asyncHandler(async (req, res) => { const data = pick(req.body, fields); if (resource === 'bugs') { const devices = cleanDevices(req.body.devices ?? [{ platform: 'Android', device: data.device, os: data.os }]); if (!devices) return res.status(400).json({ message: 'Add at least one valid tested device' }); data.devices = devices; data.device = devices[0].device; data.os = devices[0].os } if (required.some(k => !data[k])) return res.status(400).json({ message: 'Fill required fields' }); const Model = resource === 'bugs' ? Bug : TestCase; const created = await Model.create({ ...data, user: req.user._id }); if (resource === 'bugs') { req.user.device = data.device; req.user.os = data.os; const saved = (req.user.devices || []).map(d => d.toObject()); for (const d of data.devices) { const entry = { ...d, result: '' }; const i = saved.findIndex(v => v.platform === entry.platform && v.device.toLowerCase() === entry.device.toLowerCase() && v.os.toLowerCase() === entry.os.toLowerCase()); if (i < 0) saved.push(entry); else saved[i] = entry } req.user.devices = saved.slice(-20); await req.user.save() } res.status(201).json(created) })); api.patch('/' + resource + '/:id', auth, asyncHandler(async (req, res) => { const Model = resource === 'bugs' ? Bug : TestCase; const doc = await Model.findOne({ _id: req.params.id, user: req.user._id }); if (!doc) return res.status(404).json({ message: 'Not found' }); Object.assign(doc, pick(req.body, fields)); if (resource === 'bugs' && req.body.devices !== undefined) { const devices = cleanDevices(req.body.devices); if (!devices) return res.status(400).json({ message: 'Add at least one valid tested device' }); doc.devices = devices; doc.device = devices[0].device; doc.os = devices[0].os } if (required.some(k => !doc[k])) return res.status(400).json({ message: 'Fill required fields' }); doc.status = 'submitted'; doc.reviewNote = ''; await doc.save(); res.json(doc) })); api.delete('/' + resource + '/:id', auth, asyncHandler(async (req, res) => { const Model = resource === 'bugs' ? Bug : TestCase; const v = await Model.findOneAndDelete({ _id: req.params.id, user: req.user._id }); if (!v) return res.status(404).json({ message: 'Not found' }); res.json({ ok: true }) })) }
crud('bugs', bugFields, ['title', 'category', 'device', 'os', 'severity', 'priority', 'steps', 'expected', 'actual']); crud('cases', caseFields, ['feature', 'objective', 'steps', 'expected']);
api.post('/feedback', auth, asyncHandler(async (req, res) => { const message = clean(req.body.message, 3000), rating = Number(req.body.rating); if (!message || !Number.isInteger(rating) || rating < 1 || rating > 5) return res.status(400).json({ message: 'Rating (1-5) and message required' }); res.status(201).json(await Feedback.create({ user: req.user._id, rating, message })) }));
api.get('/feedback', auth, asyncHandler(async (req, res) => res.json(await Feedback.find({ user: req.user._id }).sort({ createdAt: -1 }))));
api.post('/certificates/issue', auth, asyncHandler(async (req, res) => { const validBugs = await Bug.countDocuments({ user: req.user._id, status: 'reviewed' }); if (!certificateProgress(req.user, courseModules, validBugs).eligible) return res.status(403).json({ message: 'Complete at least 22 course modules and have at least 2 bug reports marked reviewed by an administrator' }); let cert = await Certificate.findOne({ user: req.user._id }); if (!cert) cert = await Certificate.create({ user: req.user._id, code: 'GQA-' + crypto.randomBytes(7).toString('hex').toUpperCase() }); res.json(cert) }));
api.get('/certificates/download', auth, asyncHandler(async (req, res) => { const cert = await Certificate.findOne({ user: req.user._id }).select('+fileData fileName fileContentType'); if (!cert?.fileData) return res.status(404).json({ message: 'No uploaded certificate is available' }); res.type(cert.fileContentType || 'application/octet-stream'); res.attachment(cert.fileName || 'certificate'); res.send(cert.fileData) }));
api.get('/certificates/verify/:code', asyncHandler(async (req, res) => { const cert = await Certificate.findOne({ code: req.params.code }); if (!cert?.recipientName) return res.status(404).json({ message: 'Certificate not found or awaiting administrator approval' }); res.json({ code: cert.code, learner: cert.recipientName, issuedAt: cert.issuedAt, course: 'Scope GT', note: 'Course completion, not an accredited professional certification' }) }));
api.get('/admin/stats', auth, admin, asyncHandler(async (req, res) => { const [learners, bugs, cases, feedback, certificates] = await Promise.all([User.countDocuments({ role: 'learner' }), Bug.countDocuments(), TestCase.countDocuments(), Feedback.countDocuments(), Certificate.countDocuments({ recipientName: { $exists: true, $nin: ['', null] } })]); res.json({ learners, modules: courseModules.length, bugs, cases, feedback, certificates }) }));
api.get('/admin/users', auth, admin, asyncHandler(async (req, res) => {
  const users = await User.find({ role: 'learner' }).sort({ createdAt: -1 }).select('-passwordHash').lean();
  const userIds = users.map(u => u._id);
  const countByUser = (Model, filter = {}) => Model.aggregate([{ $match: { user: { $in: userIds }, ...filter } }, { $group: { _id: '$user', count: { $sum: 1 } } }]);
  const [certificates, bugCounts, caseCounts, validBugCounts] = await Promise.all([
    Certificate.find({ user: { $in: userIds } }).select('user fileName issuedAt remarks recipientName').lean(),
    countByUser(Bug), countByUser(TestCase), countByUser(Bug, { status: 'reviewed' })
  ]);
  const byUser = new Map(certificates.map(c => [String(c.user), c]));
  const bugsByUser = new Map(bugCounts.map(c => [String(c._id), c.count]));
  const validBugsByUser = new Map(validBugCounts.map(c => [String(c._id), c.count]));
  const casesByUser = new Map(caseCounts.map(c => [String(c._id), c.count]));
  res.json(users.map(u => ({ ...u, completedModules: completedIds(u), certificate: byUser.get(String(u._id)) || null, ...certificateProgress(u, courseModules, validBugsByUser.get(String(u._id)) || 0), bugCount: bugsByUser.get(String(u._id)) || 0, caseCount: casesByUser.get(String(u._id)) || 0 })));
}));
api.post('/admin/users/:id/certificate', auth, admin, asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ message: 'Invalid learner' });
  if (typeof req.body?.recipientName !== 'string' || !req.body.recipientName.trim() || req.body.recipientName.trim().length > 120) return res.status(400).json({ message: 'Enter a certificate recipient name of up to 120 characters' });
  if (typeof req.body?.remarks !== 'string' || req.body.remarks.length > 1000) return res.status(400).json({ message: 'Remarks must be at most 1000 characters' });
  const learner = await User.findOne({ _id: req.params.id, role: 'learner' });
  if (!learner) return res.status(404).json({ message: 'Learner not found' });
  const validBugs = await Bug.countDocuments({ user: learner._id, status: 'reviewed' });
  if (!certificateProgress(learner, courseModules, validBugs).eligible) return res.status(403).json({ message: 'Learner must complete at least 22 course modules and have at least 2 bug reports marked reviewed' });
  const certificate = await Certificate.findOneAndUpdate(
    { user: req.params.id },
    { $set: { recipientName: req.body.recipientName.trim(), remarks: req.body.remarks.trim() }, $setOnInsert: { code: 'GQA-' + crypto.randomBytes(7).toString('hex').toUpperCase(), issuedAt: new Date() } },
    { new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true }
  );
  res.json({ code: certificate.code, issuedAt: certificate.issuedAt, recipientName: certificate.recipientName, remarks: certificate.remarks });
}));
api.patch('/admin/users/:id', auth, admin, asyncHandler(async (req, res) => { const u = await User.findOne({ _id: req.params.id, role: 'learner' }); if (!u) return res.status(404).json({ message: 'Learner not found' }); if (typeof req.body.disabled === 'boolean') u.disabled = req.body.disabled; await u.save(); res.json(safeUser(u)) }));
api.put('/admin/users/:id/certificate-file', auth, admin, express.raw({ type: ['application/pdf', 'image/png', 'image/jpeg'], limit: '10mb' }), asyncHandler(async (req, res) => { if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ message: 'Invalid learner' }); const learner = await User.exists({ _id: req.params.id, role: 'learner' }); if (!learner) return res.status(404).json({ message: 'Learner not found' }); if (!Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ message: 'Choose a PDF, PNG, or JPEG certificate file' }); const contentType = req.get('content-type'); const suppliedName = decodeURIComponent(req.get('x-file-name') || 'certificate'); const fileName = (path.basename(suppliedName).replace(/[^a-zA-Z0-9._ -]/g, '_').slice(0, 150) || 'certificate'); const cert = await Certificate.findOneAndUpdate({ user: req.params.id }, { $set: { fileName, fileContentType: contentType, fileData: req.body }, $setOnInsert: { code: 'GQA-' + crypto.randomBytes(7).toString('hex').toUpperCase(), issuedAt: new Date() } }, { new: true, upsert: true, setDefaultsOnInsert: true }); res.json({ code: cert.code, fileName: cert.fileName, issuedAt: cert.issuedAt }) }));
api.get('/admin/bugs/export', auth, admin, asyncHandler(async (req, res) => {
  const bugs = await Bug.find().populate('user', 'name email').sort({ createdAt: -1 }).lean();
  const workbook = await createBugWorkbook(bugs);
  res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.set('Content-Disposition', 'attachment; filename="bug-reports.xlsx"');
  res.send(Buffer.from(workbook));
}));
for (const [key, Model] of [['bugs', Bug], ['cases', TestCase]]) { api.get('/admin/' + key, auth, admin, asyncHandler(async (req, res) => res.json(await Model.find().populate('user', 'name email').sort({ createdAt: -1 }).limit(500)))); api.patch('/admin/' + key + '/:id/review', auth, admin, asyncHandler(async (req, res) => { if (!['submitted', 'reviewed', 'needs_changes'].includes(req.body.status)) return res.status(400).json({ message: 'Invalid review status' }); const d = await Model.findByIdAndUpdate(req.params.id, { $set: { status: req.body.status, reviewNote: clean(req.body.reviewNote, 1000) } }, { new: true }); if (!d) return res.status(404).json({ message: 'Not found' }); res.json(d) })) }
api.get('/admin/feedback', auth, admin, asyncHandler(async (req, res) => res.json(await Feedback.find().populate('user', 'name email').sort({ createdAt: -1 }).limit(500))));
api.patch('/admin/feedback/:id', auth, admin, asyncHandler(async (req, res) => { const v = await Feedback.findByIdAndUpdate(req.params.id, { $set: { adminReply: clean(req.body.adminReply, 1000) } }, { new: true }); if (!v) return res.status(404).json({ message: 'Not found' }); res.json(v) }));
api.get('/admin/certificates', auth, admin, asyncHandler(async (req, res) => res.json(await Certificate.find().populate('user', 'name email').sort({ issuedAt: -1 }).limit(500))));
api.use((req, res) => res.status(404).json({ message: 'API route not found' })); app.use((err, req, res, next) => { console.error(err); res.status(err.name === 'ValidationError' || err.name === 'CastError' ? 400 : 500).json({ message: err.code === 11000 ? 'Duplicate value' : err.name === 'ValidationError' ? err.message : 'Request failed' }) });
const root = path.dirname(fileURLToPath(import.meta.url)); const dist = path.resolve(root, '../../client/dist'); if (process.env.NODE_ENV === 'production') { app.use(express.static(dist)); app.get('*', (req, res) => res.sendFile(path.join(dist, 'index.html'))) }
if (!isMaintenance) await mongoose.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/game_qa_academy'); app.listen(process.env.PORT || 5000, () => console.log('Game QA API on port ' + (process.env.PORT || 5000)));
