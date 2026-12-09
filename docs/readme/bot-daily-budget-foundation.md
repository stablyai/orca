# Daily bot budget foundation

This admission-ownership groundwork supports [#61446](https://github.com/stablyai/orca/issues/61446), separately from the cached usage report in [#61389](https://github.com/stablyai/orca/pull/61389). It does not configure, meter or enforce a daily budget.

## Admission evidence

New structured-chat submissions can retain `botUsageOwner` in the existing journal transaction. The optional field survives dispatch settlement, frozen input-source decoding and restart; older rows remain unattributed. No historical ownership is backfilled from a chat's current location.

The host captures and validates the owner after asynchronous admission preparation and receipt staging. Automatic queue admission captures again before each writer attempt, including retries after custody or owed-work answers. Queue insertion alone creates no charged submission. Client send parameters cannot choose an owner, and changing the live source cannot rewrite an accepted submission.

An opening message uses a host-only capture for that founding write, with the trusted candidate location when its record is not published yet. The record and message still commit together; subsequent turns use the current record rather than retaining that fallback.

The runtime recognizes explicit Look around/tidy-up session membership and the bot's dedicated home workspace ID. It does not match filesystem paths. Known structured workers are recorded as `unknown/worker`; sessions without qualified direct membership are `unknown/lineage`, and missing session records are `unknown/unavailable`. Hosts without this producer and historical rows leave the field absent. Neither unknown nor absent means zero cost or proves that no bot is responsible. The schema reserves `none` for a future authoritative non-bot classification; the initial producer does not emit it.

This works at the structured host's admission boundary, including headless runtimes and commands arriving from mobile. Terminal agent turns, provider-internal automatic turns, worker ownership and cross-host lineage remain unqualified. Persisted attribution alone must not enable enforcement or claim complete usage coverage. Older binaries may refuse stored inputs containing fields they do not understand, under the journal's existing strict forward-compatibility policy.

## Remaining work

Issue #61446 stays open. Enforcement requires qualified per-request usage with occurrence timestamps, deduplication and prices; durable daily policies and IANA calendar boundaries; and a final admission decision that covers bot chats, workers, continuations and schedules without asynchronous cross-database checks. The cached report's refresh throttle, historical timezone provenance and mutable session association do not supply those guarantees. Context occupancy is not cumulative charged usage.

The eventual guard must preserve admitted results and bounded pending mail, keep manual pause/provider quota independent, enforce owner-only policy changes, and refuse unsupported or unavailable accounting explicitly. The basis is estimated API-equivalent USD cost, not actual billed spend or subscription allowance. In-flight requests and delayed usage can exceed the observed threshold, so it is not a guaranteed billing ceiling.
