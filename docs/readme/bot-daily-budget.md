# Daily bot budgets

A bot can have an optional daily budget in **estimated API-equivalent USD**, disabled by default. Its owner sets a positive limit and an IANA time zone in the bot’s Budget settings on desktop or mobile. The bot’s owning runtime stores and enforces the policy, including when that runtime is headless or remote.

Read the same runtime’s status with:

```sh
orca bot budget --bot <name>
orca bot budget --bot <name> --json
```

The status includes used/limit, cost basis, coverage, observation time, blocking reason and next reset. The CLI is read-only. Policy writes require an authenticated owner client; bot, worker, CLI, plugin and shared-bot callers cannot raise or disable the limit. Updates use a revision check to avoid overwriting another owner edit.

Ordinary runtime pairing credentials do not authorize budget writes. A paired desktop needs the owner-granted `desktop-control` permission. Phone authorization follows the server’s delegation and key-migration records; missing, cyclic or unprivileged provenance refuses writes.

## Admission and recovery

The guard checks new protected input and checks queued work again immediately before provider enqueue. After observed usage reaches the limit, new work waits or receives `budget_exhausted`. Already admitted work may finish and exceed the limit; its process and results are preserved.

Personal messages and mail stay in the existing bounded queues. A scheduled run refused by the budget receives an explicit outcome and is withdrawn, so a reset does not replay a schedule backlog. Budget blocking does not change manual pauses, provider quota holds, accounts or models.

A day follows the configured civil calendar, including DST. Policy, day boundaries, immutable charged ownership, deduplicated usage and coverage gaps live in the journal’s existing single-writer database. Restarting, reconnecting, rotating or clearing a chat, and toggling a policy do not erase that day’s debt. Only a budget reason clears at the next day; unresolved active coverage can continue to block work.

## Metering boundary

Eligible sources are qualified first-party Claude SDK query-pipeline list-price checkpoints and verified Codex cumulative token deltas. Claude helper calls outside that query pipeline are outside this estimate. This is an observed-cost admission guard, not actual billing, subscription allowance or a guaranteed spending ceiling. In-flight requests, delayed usage and multiple model calls within a turn can exceed the threshold.

A source needs trusted ownership, ordered observations and a usable baseline. A cold resumed source without a current acquisition witness cannot silently restart at zero. Missing prices, incomplete or contradictory observations, unavailable durable state, and unsupported worker, terminal or cross-host execution paths refuse new protected work with `accounting_unavailable`. A new installation’s partial local day is also incomplete coverage.

Unmetered work admitted while the policy was off retains its coverage gap until its end is verified. A qualified completion can bound an unknown-cost turn to the affected day without erasing that day’s uncertainty. Missing or background coverage stays open across midnight. A host-wide unattributed remainder is not assigned to unrelated bots.

If saving a terminal’s certified exit fails, the runtime retries with the original exit time. Restarting before that write succeeds leaves coverage unavailable unless authoritative end proof is recovered. Remote retries retain the original request identity for later settlement; a failed worker alone does not prove that its process stopped.

Ownership comes from host records and verified dispatch/session lineage, including persisted fork and clear provenance. It is not inferred from a working directory or accepted from client send parameters. Worker reports are not another usage event. The cached report in [#61389](https://github.com/stablyai/orca/pull/61389) is not an enforcement source.

This implements the initial admission boundary proposed in [#61446](https://github.com/stablyai/orca/issues/61446). Provider/source eligibility and refusal of unsupported execution paths remain explicit review decisions for that release.
