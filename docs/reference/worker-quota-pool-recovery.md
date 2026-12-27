# Worker Quota-Pool Recovery

Per-bot opt-in recovery resumes interrupted workers across approved fallback candidates grouped by owner-configured quota pools, without switching the coordinating bot.

## Configuration (CLI / RPC)

Configure `workerFallback` on a bot (owner-only in `bots.update`; omitted or `enabled: false` preserves existing behavior):

```sh
orca bot set --bot "<bot-name>" --worker-fallback '{
  "enabled": true,
  "candidates": [
    { "agent": "codex", "model": "model-a", "quotaPool": "shared-pool" },
    { "agent": "codex", "model": "model-b", "quotaPool": "shared-pool" },
    { "agent": "antigravity", "model": "model-c", "quotaPool": "pool-c" },
    { "agent": "antigravity", "model": "model-d", "quotaPool": "pool-d" },
    { "agent": "grok", "quotaPool": "pool-e" }
  ]
}'

# Disable and clear:
orca bot set --bot "<bot-name>" --worker-fallback off
```

- Quota pool IDs are opaque owner-defined strings (lowercase `a-z`, `0-9`, `.`, `_`, `:`, `-`, up to 64 chars). Orca does not hardcode vendor or account groupings.
- When `quotaPool` is omitted on a candidate, it defaults to `agent:<agent>`.
- Up to 16 candidates per bot; duplicate `(agent, model, effort)` entries are rejected.
- `workerFallback` is owner-only and never mutated by agents or teammates.

## Exhaustion, Reset, and Reactivation

- Only confirmed quota exhaustion (`failureKind === "usageLimitReached"`) marks a pool exhausted and triggers pool-skipping recovery.
- Transient failures, failed tests, auth failures (`notSignedIn`, `antigravityAuthUnreachable`), ordinary turn errors, and user stops never mark a pool exhausted.
- Pool state is persisted in `orchestration.db` (`worker_quota_pools`) keyed by `(scope_id, pool_id)`.
- An exhausted pool stays skipped for every candidate in that pool until `resetsAt` passes or the owner manually reactivates it.
- Exhaustion without a reset time stays skipped across restarts until manual reactivation.
- The coordinating bot's `agent`, `launch`, `chatAgent`, and Home Chat default are never changed.

## Status, Checkpoints, and Manual Reset (CLI)

```sh
# Show quota pool states (and optional task recovery outcome):
orca orchestration quota-pools --scope "<bot-id>" [--task "<task-id>"] --json

# Manually reactivate an exhausted pool before its reset time (owner-only):
# Note: this restores pool eligibility for future turns/retries; it does NOT replay a paused event.
orca orchestration quota-pool-reset --scope "<bot-id>" --pool "<pool-id>" --json

# After inspecting a paused checkpoint and reactivating a pool (if needed), manually retry the same Task:
orca orchestration worker-start --task "<task-id>" --retry-of "<dispatch-id>" --worktree "id:<worktree-id>" --agent "<agent>"

# Record a durable checkpoint during a task (partial updates merge and preserve prior pending effects and canonical worktree):
orca orchestration checkpoint-record \
  --task "<task-id>" \
  --worktree "<worktree-id>" \
  --completed "Implemented core logic" \
  --pending "Run final checks" \
  --check "pnpm tc:node:passed:0 errors" \
  --effect "git_push:uncertain:origin/feat/demo:<sha>" \
  --summary "Core done, push outcome uncertain"

# Read latest checkpoint and recovery record (accepts raw worktree id or id:<worktree-id>; works after a manual coordinator switch):
orca orchestration checkpoint-read --task "<task-id>" --json
orca orchestration checkpoint-read --worktree "<worktree-id>" --json
```

## Support Scope & Safety Limits

- Automatic recovery handles local structured chat workers with a resolved local worktree.
- Paired-server remote placements, SSH/remote worktree connections, direct chat assignments without a worker worktree, and non-structured terminal downgrades fail closed and pause safely.
- Folder workspaces without Git preserve original files and store only manually recorded steps, checks, and effects.
- Git push reconciliation inspects the remote's actual push URL (`git remote get-url --push`), verifies exact `refs/heads/<branch>` match and full commit ancestry, and fails closed as `uncertain` on divergence or missing objects.
- Pull request reconciliation queries the exact GitHub `owner/repo` with `--head` (owner-qualified when known) and `--base` filters, checks `OPEN` state (never confirms closed/merged historical PRs as newly created), and fails closed as `uncertain` on non-GitHub remotes without a probe, ambiguous matches, invalid JSON, or timeouts.
- Owner CLI commands (`bot set --worker-fallback` and `orchestration quota-pool-reset`) succeed for local owner CLI and Desktop callers when no worker/chat/bot/peer/teammate/mobile/plugin identity is attached; workers, bots, teammates, peers, and paired CLI agents are refused.

## Runtime Pipeline

When a chat worker hits a confirmed `usageLimitReached` turn failure, `escalateChatWorkerError` invokes the host-wired `createWorkerQuotaRecoveryRuntimeHook`:

1. Resolves the owning bot from the dispatch creator or run coordinator session workspace (`botOfHomeWorkspace`) and checks its live `workerFallback` policy.
2. Acquires an atomic recovery claim in `worker_quota_recoveries` (`event_key` idempotency + partial unique index on `task_id WHERE status = 'claiming'`; stale claims from prior `runtime_epoch` values are superseded on restart).
3. Persists exhaustion for the candidate's entire `quotaPool` in `worker_quota_pools`.
4. Automatically captures live git/worktree facts (`branch`, `headSha`, `dirty`, `pendingChanges`) into `worker_task_checkpoints` while preserving worker-recorded steps, checks, and external effects.
5. Reconciles every `uncertain` external effect before retry:
   - `git_push`: compares local HEAD/reference against `git ls-remote --heads <remote> <branch>` and `git merge-base --is-ancestor` (`confirmed`, `not_started`, or fail-closed `uncertain` on diverged/unreachable remotes).
   - `pull_request`: queries an injected provider probe or `gh pr list` on GitHub remotes (`confirmed`, `not_started`, or fail-closed `uncertain` on non-GitHub remotes without a probe, CLI/network errors, invalid JSON, or ambiguous matches).
   - Other effect kinds fail closed as `uncertain`.
   - Any remaining `uncertain` effect pauses recovery with `paused_uncertain_side_effect`, saves the checkpoint, leaves the interrupted dispatch unfenced, and reports to the coordinator.
6. Selects the first approved candidate outside exhausted pools whose permission mode preserves the interrupted worker's exact ceiling (`resolvePreservedPermissionMode`, failing closed on `own` or unsupported modes).
7. Atomically fences and retires the exhausted dispatch (`status = 'failed'`, `capability_revoked_at` set, `consumer_generation` incremented, `worker_dispatches.state = 'abandoned'`, `tasks.status = 'failed'`).
8. Launches the successor via `startLocalWorker` in the same worktree with unchanged `parentPermission` and the durable checkpoint `resumeBrief` (recorded in `brief_context.extraSpec` and included in the initial task spec).
9. Reports exhausted pool, successor worker/dispatch, and `coordinatorSwitched: false`.

## RPC Surface

- `orchestration.checkpointRecord` — append a typed checkpoint revision for a task/worktree.
- `orchestration.checkpointRead` — read the latest checkpoint and recovery record by `task` or `worktree`.
- `orchestration.quotaPoolsList` — list quota pool states for a `scopeId` (and optional latest recovery for a `task`).
- `orchestration.quotaPoolReactivate` — owner-only manual reactivation of an exhausted pool.
