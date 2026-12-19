# Account fallback policy

Settings > AI Accounts > Account fallback previews the chain and exports it as
`quibo-account-fallback.json`. Quibo does not dispatch with it or read the factory;
a dispatcher consumes the file.

```json
{
  "version": 1,
  "kind": "quibo.account-fallback-policy",
  "exhaustedAtPercent": 100,
  "chain": [
    { "provider": "cursor" },
    {
      "provider": "claude",
      "accountId": "account-id",
      "label": "Work",
      "requiresEnv": "LH_ALLOW_CLAUDE_WORKER"
    }
  ]
}
```

## Dispatcher rules

Walk `chain` in order and use the first eligible entry. An entry is skipped when:

- `requiresEnv` is set and that environment variable is not exactly `1` in the dispatcher.
- The account is signed out.
- A quota window is at or above `exhaustedAtPercent` and has not reset yet
  (Cursor: monthly plan; Claude: 5-hour and weekly).

An account with no usage reading stays eligible.

## Contents

- Claude accounts appear in roster order; paused accounts are left out.
- `label` is for humans and may be an email address. Match on `accountId`.
- The file is a snapshot: export it again after adding, reordering or pausing accounts.
