# Game QA Academy — MERN Edition

MERN conversion of the supplied `Game QA Academy — Learner Studio` HTML mockup. Preserves its midnight-blue / lime branding, original course lessons and theory entries, QA practice workflows, portfolio, and certificate eligibility rules.

## Requirements
- Node.js 20+
- MongoDB 6+ running locally or MongoDB Atlas connection string

## Run locally

```bash
cd server
cp .env.example .env
# Edit JWT_SECRET (32+ chars), ADMIN_EMAIL, ADMIN_PASSWORD (12+ chars), and optionally MONGODB_URI
npm install
npm run seed
npm run dev
```

In a second terminal:

```bash
cd client
npm install
npm run dev
```

Open http://localhost:5173 for learner sign-in and registration. Open http://localhost:5173/admin for administrator sign-in, using the admin email/password from `.env`.

To enable learner Google sign-in, create a Google OAuth web client, add the frontend origin (for example `http://localhost:5173`) to its authorized JavaScript origins, and set `GOOGLE_CLIENT_ID` in `server/.env`. Restart the server. The client ID is public and is supplied to the browser by the server. New Google users get a learner account; existing password accounts are not automatically linked and should continue to use their existing sign-in method. Google sign-in is unavailable when the client ID is unset.

Or after installing both subprojects, from repository root run `npm install` and `npm run dev`.

## Production

Use environment variables for secrets, HTTPS behind a reverse proxy, and MongoDB credentials restricted to this database. Set `NODE_ENV=production` and configure `CLIENT_ORIGIN` for your deployed hostname. Build the React client with `npm run build --prefix client`, then start the Express server with `npm start --prefix server`. The server serves the built client automatically in production.

Set `VITE_SITE_URL` to the public site origin (for example, `https://example.com`) when building the client so social sharing tags use an absolute image URL. It can be set in `client/.env.production` or in the build environment.

To temporarily take the site offline, set `IS_MAINTAIN=true` in `server/.env` (or the server environment) and restart the server. Visitors will see a maintenance page and API requests will receive HTTP 503. Set it to `false` and restart to restore normal service. No client rebuild is needed.

### AWS Lightsail redeploy

The repository includes `deploy.sh` for the usual steps after `git pull`: install the exact locked dependencies, build the client, and restart the application. Give it execute permission once, then run it after each pull:

```bash
chmod +x deploy.sh
git pull
./deploy.sh
```

The script uses PM2 when it is installed. Its default app name is `game-qa-academy`; override it if your existing PM2 process has a different name:

```bash
PM2_APP_NAME=my-existing-app ./deploy.sh
```

If the app is managed by systemd instead, provide the service name:

```bash
SYSTEMD_SERVICE=game-qa-academy ./deploy.sh
```

Use `./deploy.sh --no-restart` to only install and build. The optional `--seed` flag runs `npm run seed --prefix server`, which provisions the configured administrator if needed.

### Adding the student sessions

The curriculum contains 22 individually completable modules based on the two student session PDFs. The server reads course and theory content from `server/src/modules.json` and `server/src/theory.json`; these files, not the database or admin editor, are the source of truth. Learner completion remains stored in MongoDB and follows the learner across devices.

Before deploying this change to an existing database, back it up and run `node src/migrate-course-progress.js` from the `server` directory with the intended `MONGODB_URI`. This maps previous completion records to the file-based module IDs without deleting the original records. Run it before removing old module records; unmatched references cannot be mapped and are reported. The migration is safe to repeat. Theory slides are associated with modules by `moduleLegacyId`.

Certificate eligibility requires completing all 22 file-based modules, plus the existing bug report and test case requirements. Change course content in the application files and redeploy to publish changes.

If frontend and backend are hosted on different origins, configure cookies and CSRF defense appropriately before production deployment; the supplied application assumes a same-origin reverse-proxy setup.

## Core roles and features

**Learner:** email/password accounts, profile editing, learning dashboard, lesson modules and completion, bug reports, test cases, editing/deleting own artifacts, portfolio JSON export, feedback, and server-issued verifiable completion certificates.

**Admin:** overview metrics, learner enable/disable, read-only course content, submission review with notes/status, feedback replies, and certificate issuance with optional learner-visible remarks. Administrators set and can update the certificate recipient name, independently of the learner profile name. Administrators can issue certificates regardless of learner progress.

Existing certificates without an administrator-set recipient name remain unavailable for viewing and public verification until an administrator enters and saves the name in Learner Accounts. Learner certificate requests also require this approval. Previously issued certificate records and codes are retained.

**Eligibility:** complete every course module, submit >=1 bug report, and submit >=1 test case. Certificate codes are generated and stored on the server. Certificates reflect course completion only, not an external accreditation.

**Security foundations:** bcrypt password hashes, HttpOnly SameSite cookies carrying signed JWTs, per-request account lookup, authorization on all protected endpoints, learner ownership checks for artifacts, login rate limiting, Helmet, request body limits, and validation of required fields. This is a starter implementation, not a completed security audit.

## Routes

- `POST /api/auth/register`, `POST /api/auth/login`, `POST /api/auth/admin/login`, `POST /api/auth/logout`, `GET/PATCH /api/auth/me`
- `GET /api/dashboard`, `GET /api/modules`, `POST /api/modules/:id/complete`, `GET /api/theory`
- `GET/POST /api/bugs`, `PATCH/DELETE /api/bugs/:id`
- `GET/POST /api/cases`, `PATCH/DELETE /api/cases/:id`
- `GET/POST /api/feedback`
- `POST /api/certificates/issue`, `GET /api/certificates/verify/:code`
- `GET /api/admin/stats`, `GET /api/admin/users`, `PATCH /api/admin/users/:id`
- `POST /api/admin/users/:id/certificate` issues a certificate or updates its remarks.
- `GET /api/admin/bugs`, `GET /api/admin/cases`, `PATCH /api/admin/:type/:id/review`
- `GET /api/admin/feedback`, `PATCH /api/admin/feedback/:id`, `GET /api/admin/certificates`

## Differences from original HTML

Original is a standalone browser-local simulator with optional 4-digit local PIN and browser-generated certificates. Here those are deliberately replaced by server-authenticated accounts, MongoDB state and server-issued certificate IDs. No payment, grading/exam engine, file upload, email, or learner import is implemented. Attachment support is currently URL/reference text only. Export is JSON; browser printing provides certificate PDF via print dialogue. Admin content management is basic and requires styling polish for larger content volumes.

## Source conversion

`extract.cjs` extracts the original six modules and 12 theory entries from the source HTML into JSON seed data. This source file itself is not included; the extracted dataset is included under `server/src/`.
