# @quibo/core

Quibo's own logic (engine bridge, hub config, adapters), kept outside Orca core.

```sh
pnpm --filter @quibo/core build
pnpm --filter @quibo/core typecheck
pnpm --filter @quibo/core test
```

## Hub config

A hub is a folder with `workspace.json` (shared) and an optional, uncommitted `workspace.local.json` that overrides it key by key (`null` removes a key). Secrets are never written there: the Postgres DSN is a reference to an env var, an env file or an OS secret store item. See `src/hub/schema.ts`.

A `keychain` reference reads the macOS Keychain, or the Linux secret store through `secret-tool` (package `libsecret-tools`), and uses its optional `fallback` env file when the store has no answer:

```json
{
  "keychain": { "service": "quibo", "account": "postgres" },
  "fallback": { "envFile": ".env", "key": "FACTORY_DSN" }
}
```

API keys and webhook secrets use the same references through `resolveSecret`.

`findHubRoot` picks the hub: `$FACTORY_HUB`, else the nearest folder with `workspace.json` above the working directory, else the path in `~/.config/factory/hub`. `createProjectSwitcher` holds the active project (one hub per project); switching it rebinds the Postgres reader, ticket CLI, MCP client and health heartbeats, and closes the previous connections.

## Session metadata sync

`createSessionSync` stores the active workspace/ticket/session, pins, unread acks and layout preferences in one Postgres table, keyed by project name. The newest change wins, except acks, which only move forward. It needs a DSN with write access, and `migrate()` run once creates the table. The app does not call it yet.

## Worker list

`watchWorkerList` polls a `HostAdapter` and reports the sessions named `<role>[-<ticket>]` (roles: worker, tester, coordinator, retro), grouped by status and capped at 10. `buildWorkerList` is the one-shot form.

## Example panels

`examples/panels/` holds two panel templates that only print sample data. Copy one into `<hub>/panels/`, rename it and replace its sample output; `src/panels/contract.ts` defines what each verb may print.
