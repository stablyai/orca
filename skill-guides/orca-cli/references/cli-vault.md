# CLI Vault, Sealed Secrets & Agent Shield

Orca seals CLI credentials, API keys, and Global / Project / Folder secrets in the host OS keychain so agents can invoke authenticated tools and run project commands **without ever seeing raw tokens, keys, or `.env` values**.

## 1. CLI Vault (`ORCA cli`)

Supported providers: `aws`, `gh`, `gcloud`, `sentry`, `twilio`, `stripe`, `eas`, `vercel`, `fly`, `supabase`, `kubectl`, `docker`, and user-configured **Custom CLIs** (managed in **Settings > Secrets & Vault**).

```text
# List available sealed CLI profiles (name, provider, account label, access mode, daily usage)
ORCA cli list --json

# Run an authenticated CLI command through a vaulted profile
ORCA cli run --profile <PROFILE_NAME> -- <args...>

# Examples:
orca cli run --profile aws-default -- sts get-caller-identity --profile Production
ORCA cli run --profile gh-default -- pr list --repo owner/repo
ORCA cli run --profile gcloud-default -- projects list
ORCA cli run --profile sentry-default -- auth status
ORCA cli run --profile twilio-default -- phone-numbers:list
ORCA cli run --profile stripe-default -- customers list --limit 5
```

How it works:

- Credentials are decrypted into an ephemeral RAM-only directory (`/dev/shm` on Linux) for the single command execution and deleted immediately on exit.
- **Read-only commands** auto-run when the profile's access mode is `allow-readonly`.
- **Mutating commands** prompt the user for confirmation in Orca.
- **Secret-exfiltration commands** (for example `gh auth token`, `aws secretsmanager get-secret-value`, `kubectl get secret`, `eas credentials`, `vercel env pull`, `fly auth token`) are hard-blocked (`status: blocked_secret_exfil`).
- Any token/secret value appearing in `stdout` or `stderr` is automatically scrubbed.

## 2. Sealed Secrets (`ORCA secrets`)

Replaces plaintext `.env` files. Secrets support three scopes with automatic precedence **`Folder > Project > Global`** based on the current working directory (`cwd`):

- **Global, Project & Folder secrets & environment** are managed in **Settings > Secrets & Vault** (and **Project Settings > Secrets & environment**), including bulk **Import .env**.

```text
# List declared secret names and scopes available in the current directory (values are never printed)
ORCA secrets list --json

# Run a command with sealed secrets injected in memory only (output is scrubbed)
ORCA secrets run -- <command> [args...]

# Inject only specific secret names
ORCA secrets run --secret DATABASE_URL --secret STRIPE_SECRET_KEY -- pnpm test:e2e
```

## 3. Saved API Keys (`ORCA keys` / `ORCA http`)

See `references/api-keys.md` for full details:

```text
ORCA keys list --json
ORCA http --key <KEY_NAME> https://api.example.com/v1/resource --json
ORCA keys run --key <KEY_NAME> -- python3 script.py
```

## 4. OS Agent Secret Shield (`ORCA sandbox`)

```text
# Check OS sandbox status (Linux Bubblewrap PID namespace + hidden credential paths, macOS Seatbelt)
ORCA cli shield-status --json

# Run a command with native credential directories hidden via tmpfs / Seatbelt
ORCA sandbox run -- <command> [args...]
```

## Standing Security Rules

1. **Never** read `~/.aws`, `~/.config/gh`, `~/.config/gcloud`, `~/.config/sentry`, `~/.twilio-cli`, `~/.config/stripe`, `.env`, or Orca's vault files directly.
2. **Never** ask the user to paste tokens, passwords, or API keys into chat when a vaulted profile, API key, or sealed secret can be used.
3. On `denied` or `blocked_secret_exfil`, stop and tell the user; do not retry or look for the credential elsewhere.
4. If a profile or secret is missing, tell the user to add or import it in **Settings > Secrets & Vault** or **Project Settings > Secrets & environment** (including **Import .env**).
