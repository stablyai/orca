# @quibo/core

Quibo's own logic (engine bridge, hub config, adapters), kept outside Orca core.

```sh
pnpm --filter @quibo/core build
pnpm --filter @quibo/core typecheck
pnpm --filter @quibo/core test
```

## Hub config

A hub is a folder with `workspace.json` (shared) and an optional, uncommitted `workspace.local.json` that overrides it key by key (`null` removes a key). Secrets are never written there: the Postgres DSN is a reference to an env var, a macOS Keychain item or an env file. See `src/hub/schema.ts`.
