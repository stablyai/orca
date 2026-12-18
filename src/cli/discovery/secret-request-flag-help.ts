export const SECRET_REQUEST_FLAG_HELP: Record<string, string> = {
  name: '--name <NAME>          The env var the secret is handed over as (letters, digits, _)',
  why: '--why <text>           What it is for, shown to your owner on the card',
  scope: '--scope <scope>        project (default), bot or once: where the value is kept',
  verify:
    '--verify               Only check the answer against the value `orca secret set` sealed; keep nothing',
  project: '--project <id>         The project to keep it in, when the workspace has none',
  timeout: '--timeout <seconds>    How long to wait for an answer (default 1800)'
}
