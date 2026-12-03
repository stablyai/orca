# Shared API keys

The user keeps API keys in Settings > API keys. Agents use them through Orca and never see the value. When a task needs an API key, run `ORCA keys list --json` before asking the user for one; ask only when no listed key fits.

```text
ORCA keys list --json
ORCA http --key <name> https://api.example.com/v1/items --json
ORCA http --key <name> --method POST --header 'Content-Type: application/json' --data-stdin https://api.example.com/v1/items --json < body.json
ORCA http --key <name> --output report.pdf https://api.example.com/v1/report --json
ORCA keys run --key <name> [--key <name>]... -- <command> [args...]
```

Which one to use:

- One API call, or a few: `ORCA http --key`. Orca sends the request with the key attached and returns `{status, headers, body}`. Every copy of the key in the answer is replaced with `[redacted]`.
- A script or SDK that reads the key from an environment variable: `ORCA keys run --key <name> -- <command>`. Only keys listed with `envAllowed: true` work here; each is set under its `envName`. The command runs in your current folder with your stdin; its stdout and stderr come back with the key replaced by `[redacted]`, and its exit code is passed through.
- A bot whose key is set to allow it without asking, with env allowed, already has the key in its environment from the start, under the listed `envName`. Check with `ORCA keys list` rather than printing the environment.

Rules for `ORCA http --key`:

- https only, and only to a host on the key's `allowedHosts`. Any other host returns `host_not_allowed`.
- Only the methods on the key's `allowedMethods` (a new key allows GET, HEAD and POST). Any other returns `method_not_allowed` before the user is asked; tell the user rather than trying another key.
- A key set to allow your bot without asking does so up to its `dailyLimit` uses a day (`usedToday` counts them; `null` means no limit). Past it the user confirms each further use that day, and when Orca cannot ask, the call returns `denied`. Every use counts, whether `http --key` or `keys run`.
- Redirects are not followed. A 3xx comes back as is; call the new URL yourself, and the same host check applies.
- Do not set the key's own header (or its query parameter) yourself; that request is refused. Other headers go in `--header 'Name: value'`, once per header.
- A body comes from `--data-stdin` or `--data-file <path>`, at most 512 KiB, never from the command line. Answers over 8 MiB return `too_large`; a request has 60 seconds. A binary answer comes back as base64 (`bodyEncoding: "base64"`); use `--output <file>` to save the bytes instead.

Statuses other than `ok`: `denied` (the user refused, or the key is not for agents), `no_key` (no key by that name; run `ORCA keys list`), `host_not_allowed`, `method_not_allowed`, `env_not_allowed` (`keys run` with a key that is not allowed in env), `invalid_request`, `timeout`, `too_large`, `failed`. On `denied`, stop and tell the user; do not retry or look for the key elsewhere.

Unless the user set a key to allow your bot, the user confirms each use with Touch ID or a dialog, so the call waits for them. Keys set to never are not listed. Paired and remote Orca clients cannot use keys.

A script started by `ORCA keys run` holds the real key: it can print it, write it to a file, or send it anywhere, and Orca can only replace it in the output it passes back. Run only code you and the user trust that way, and never print, save, or send the key yourself.
