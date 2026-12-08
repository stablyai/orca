---
name: orca-cli-vault
description: >-
  Use Orca's sealed CLI Vault (`orca cli`), Sealed Secrets (`orca secrets`, Global / Project /
  Folder scopes), API Keys Gateway (`orca keys` / `orca http`), and OS Agent Secret Shield (`orca
  sandbox`) so agents can invoke authenticated CLIs (aws, gh, gcloud, sentry, twilio, stripe, eas,
  vercel, fly, supabase, kubectl, docker, custom) and run commands requiring `.env` secrets without
  ever reading raw credentials. Use whenever a task needs cloud/SaaS CLI access, project or global
  secrets, saved API keys, or checking/running inside the Agent Secret Shield.
---

# Orca CLI Vault, Sealed Secrets & Agent Shield

Orca seals CLI credentials, API keys, and Global / Project / Folder secrets in the host OS keychain so agents can use them **without ever seeing raw tokens, keys, or `.env` values**.

`ORCA` is a placeholder for the executable you resolved in the stub; substitute it before running.

## 1. CLI Vault (`ORCA cli`)

Supported providers: `aws`, `gh`, `gcloud`, `sentry`, `twilio`, `stripe`, `eas`, `vercel`, `fly`, `supabase`, `kubectl`, `docker`, and user-configured **Custom CLIs** (managed in **Settings > Secrets & Vault**).

```text
ORCA cli list --json
ORCA cli run --profile <PROFILE_NAME> -- <args...>
```

- Credentials are materialized only in RAM (`/dev/shm` on Linux) for the single command and deleted immediately on exit.
- Read-only commands auto-approve when the profile is set to `allow-readonly`; mutating commands prompt the user; secret-exfiltration commands are hard-blocked (`blocked_secret_exfil`); output is scrubbed.

## 2. Sealed Secrets (`ORCA secrets`)

Replaces plaintext `.env` files with automatic **`Folder > Project > Global`** scope precedence based on `cwd`:

- **Global, Project & Folder secrets & environment**: **Settings > Secrets & Vault** (and **Project Settings > Secrets & environment**), including bulk **Import .env**.

```text
ORCA secrets list --json
ORCA secrets run -- <command> [args...]
ORCA secrets run --secret DATABASE_URL -- pnpm test:e2e
```

## 3. Saved API Keys (`ORCA keys` / `ORCA http`)

```text
ORCA keys list --json
ORCA http --key <KEY_NAME> https://api.example.com/v1/resource --json
ORCA keys run --key <KEY_NAME> -- python3 script.py
```

For full HTTP / gateway rules, load `ORCA skills get orca-cli --reference api-keys`.

## 4. OS Agent Secret Shield (`ORCA sandbox`)

```text
ORCA cli shield-status --json
ORCA sandbox run -- <command> [args...]
```

## Standing Security Rules

1. **Never** read `~/.aws`, `~/.config/gh`, `~/.config/gcloud`, `~/.config/sentry`, `~/.twilio-cli`, `~/.config/stripe`, `.env`, or Orca's vault files directly.
2. **Never** ask the user to paste tokens, passwords, or API keys into chat when a vaulted profile, API key, or sealed secret can be used.
3. On `denied` or `blocked_secret_exfil`, stop and tell the user; do not retry or look for the credential elsewhere.
4. If a profile or secret is missing, tell the user to add or import it in **Settings > Secrets & Vault** or **Project Settings > Secrets & environment**.
