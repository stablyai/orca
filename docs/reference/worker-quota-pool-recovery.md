# Worker Quota-Pool Recovery

Per-bot opt-in recovery resumes interrupted workers across approved fallback candidates grouped by owner-configured quota pools, without switching the coordinating bot.

## Configuration

Set `workerFallback` on a bot record (owner-only in `bots.update`; omitted or `enabled: false` preserves existing behavior):

```json
{
  "enabled": true,
  "candidates": [
    { "agent": "codex", "model": "model-a", "quotaPool": "shared-pool" },
    { "agent": "codex", "model": "model-b", "quotaPool": "shared-pool" },
    { "agent": "antigravity", "model": "model-c", "quotaPool": "pool-c" },
    { "agent": "antigravity", "model": "model-d", "quotaPool": "pool-d" },
    { "agent": "grok", "quotaPool": "pool-e" }
  ]
}
```

- Quota pool IDs are opaque owner-defined strings (lowercase `a-z`, `0-9`, `.`, `_`, `:`, `-`, up to 64 chars). Orca does not hardcode vendor or account groupings.
- When `quotaPool` is omitted on a candidate, it defaults to `agent:<agent>`.
- Up to 16 candidates per bot; duplicate `(agent, model, effort)` entries are rejected.
- `workerFallback` is never mutated by agents or teammates.

## Exhaustion, Reset, and Reactivation

- Only confirmed quota exhaustion (`failureKind === "usageLimitReached"`) marks a pool exhausted and triggers pool-skipping recovery.
- Transient failures, failed tests, auth failures (`notSignedIn`, `antigravityAuthUnreachable`), ordinary turn errors, and user stops never mark a pool exhausted.
- Pool state is persisted in `orchestration.db` (`worker_quota_pools`) keyed by `(scope_id, pool_id)`.
- An exhausted pool stays skipped for every candidate in that pool until `resetsAt` passes or the owner manually reactivates it via `orchestration.quotaPoolReactivate`.
- Exhaustion without a reset time stays skipped across restarts until manual reactivation.
- The coordinating bot's `agent`, `launch`, `chatAgent`, and Home Chat default are never changed.

## Durable Task and Worktree Checkpoints

Checkpoints are stored in `orchestration.db` (`worker_task_checkpoints`), keyed by `(task_id, revision)` and indexed by `worktree_id`. Because they live outside coordinator session memory, they remain readable after a manual coordinator switch.

Each checkpoint tracks:

- `completedSteps`
- `pendingChanges`
- `verification` (`passed`, `failed`, `not_run`, `unknown`)
- `externalEffects` (`git_push`, `pull_request`, `merge`, `deploy`, `external_write`, `other` with `confirmed`, `not_started`, or `uncertain`)
- `branch`, `headSha`, `dirty`, `summary`, `recordedBy`
- `exhaustedPool` and `successor`

Use `orchestration.checkpointRecord` and `orchestration.checkpointRead` to write or inspect checkpoints by `task` or `worktree`.

## Reconciliation, Safety, and Atomicity

- **Atomic single active worker:** `worker_quota_recoveries` enforces idempotency by `event_key` (`<dispatchId>:<turnKey>`) and mutual exclusion per `task_id` via a partial unique index on `status = 'claiming'` inside `BEGIN IMMEDIATE` transactions. Concurrent triggers launch at most one successor. Stale `'claiming'` rows from a prior `runtime_epoch` are superseded safely on restart.
- **External side-effect reconciliation:** Before launching a successor, every `uncertain` external effect is passed to `reconcileExternalEffect`. If any effect cannot be confirmed (`uncertain`, no reconciler, or error), recovery pauses with `paused_uncertain_side_effect`, saves the checkpoint, and reports to the coordinator without launching a retry. Confirmed effects are listed in the successor brief as do-not-repeat.
- **Unchanged permissions:** Candidate selection verifies permission compatibility via `resolvePreservedPermissionMode`. Successors never escalate above the interrupted worker's permission mode and fail closed (`paused_no_safe_candidate`) when unchanged permissions cannot be preserved.
- **Reporting:** Recovery reports and persisted recovery rows record both the exhausted pool and the successor worker (or pause reason and skipped candidates).

## RPC Surface

- `orchestration.checkpointRecord` — append a typed checkpoint revision for a task/worktree.
- `orchestration.checkpointRead` — read the latest checkpoint and recovery record by `task` or `worktree`.
- `orchestration.quotaPoolsList` — list quota pool states for a `scopeId` (and optional latest recovery for a `task`).
- `orchestration.quotaPoolReactivate` — owner-only manual reactivation of an exhausted pool.
