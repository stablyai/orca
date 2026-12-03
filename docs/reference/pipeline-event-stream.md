# Pipeline event stream

The pipeline event API exposes committed progress for a single Run over the authenticated Orca runtime connection. It supports local CLI sockets, paired runtime WebSockets and the desktop runtime subscription bridge. The CLI writes one JSON object per line to stdout. Each record has `schemaVersion: 1`. Feature discovery advertises `pipeline-events@1`, independently of the CLI's `--api-version 3` opt-in and the Run's pipeline engine version.

## Read and follow

```sh
orca pipeline stream describe --api-version 3
orca pipeline stream snapshot --api-version 3 --id "$run" --project-id "$project" --instance-id "$instance"
orca pipeline stream follow --api-version 3 --id "$run" --project-id "$project" --instance-id "$instance" --until-terminal
orca pipeline stream follow --api-version 3 --id "$run" --project-id "$project" --instance-id "$instance" --input-file cursor.json
```

Use the regular `--environment` or `--host` selection for a paired runtime. The Run, project and workspace instance must match the live workspace on that runtime. `--runtime-id`, if supplied, pins the current runtime process in addition to the durable cursor scope. After a restart, omit that transient pin or obtain its new value from the same selected host. The v2 journal uses `local` for the execution host relative to its owning runtime. The stream binds that Run to the durable Orca installation ID so another host's equivalent `local` value cannot accept its cursor.

Without a cursor the CLI emits a `snapshot` first and follows strictly after its `watermark`. To reconnect, supply the last cursor whose facts your consumer applied, using `--input-file` or `--input-json`. The file contains only the cursor object, for example `{"scope":{"hostId":"host-1","workspaceInstanceId":"instance-1","runId":"run-1","streamGeneration":1},"sequence":17}`. The CLI starts from that cursor and emits each retained subsequent fact in sequence order. With `--until-terminal`, a completed snapshot or a terminal frame ends the CLI successfully. API subscribers can stay attached after a terminal fact.

| Record             | Meaning                                                                                                                                                                                                   |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `snapshot`         | The public Run facts and their watermark, taken from one committed journal row.                                                                                                                           |
| `subscribed`       | `acceptedCursor` is the replay start. `watermark` is the high-water mark at attach and is informational.                                                                                                  |
| `event`            | Committed progress or a blocked state. `cursor` is the stable event identity, `run.revision` is the corresponding Run revision, and `change` identifies the journal operation.                            |
| `terminal`         | The durable Run state is `completed`, `failed` or `cancelled`. V2 produces `completed` and `failed`. Process exit and cleanup have their own lifecycles.                                                  |
| `source`           | A committed operation, resource or parallel branch fact. `source.kind` selects its payload schema. `run` carries the Run state at the projection fence.                                                   |
| `ack`              | The subscription accepted the client's cumulative `appliedCursor`. The CLI sends an ACK after writing the fact. A downstream consumer persists its own cursor after its own application succeeds.         |
| `heartbeat`        | The journal tail was checked successfully and there was no pending delivery.                                                                                                                              |
| `events_lost`      | This subscription ended. `recovery: "replay"` resumes from the last **applied** cursor. `recovery: "reset"` requires a fresh authorized snapshot. The `deliveredCursor` is diagnostic.                    |
| `transport_status` | The CLI observed transport closure or three seconds without a valid stream frame. Resume from the last cursor your consumer applied.                                                                      |
| `error`            | A versioned refusal, such as unavailable capability, denied permission, workspace replacement or invalid cursor. RPC admission and authentication failures can also arrive in the runtime error envelope. |

The public projection includes Run state, revision and stage/visit IDs. `invocationId`, when available, identifies the latest invocation reserved for that visit at the projected revision. Raw worker results, operator reasons and provider data stay in their existing authorities. The stream is read-only. ACKs govern flow control for one subscription and leave pipeline execution, retention and the orchestration mailbox alone.

## Reconnect and API use

1. Call `pipeline.events.v1.describe` to discover the methods and JSON Schemas. Call `pipeline.events.v1.snapshot` with `id`, `projectId`, `expectedInstanceId` and optionally `expectedRuntimeId`. Install the snapshot and its watermark together.
2. Open `pipeline.events.v1.subscribe` on the runtime's streaming transport with the same selector and `cursor`. `pipeline.events.v1.page` accepts the same parameters plus an optional `limit` of 1 to 50 for bounded historical reads. Request the next page from the last applied event when its sequence is below the page watermark.
3. Apply only the next contiguous sequence in the same scope. Deduplicate an already applied fact by its full cursor, and refuse a lower Run revision or a sequence gap. Install linked source facts at their own cursor and retain the Run state at its revision fence. Keep the installed projection if a delayed snapshot from the same scope has a lower watermark. For a new generation, obtain a fresh authorized snapshot before replacing the existing projection. Drop frames from the retired subscription.
4. After persisting an applied cursor, send the typed `ack` to `pipeline.events.v1.ack` with the current `subscriptionId`. The host accepts duplicate ACKs and refuses cursors outside the delivered range. Up to 16 facts can await acknowledgment. A one-second stall in applied progress produces `slow_consumer`, followed by a new subscription when the client reconnects.
5. Wake notifications accelerate catch-up. An open subscription also checks the journal every second when idle, including after the last commit. A read that exceeds its one-second deadline produces `tail_deadline`; if the transport cannot carry the loss record, the client watchdog reports a disconnect. The same-scope cursor ahead of the journal is refused. A generation mismatch or retained-history gap returns an explicit snapshot reset.

V2 admission remains limited to local Git worktrees on the execution host. A paired CLI can observe such a Run on that host. Direct phone access follows the existing mobile method allowlist.

## Linked journal facts

The same authenticated snapshot, page and subscription methods project source facts on the Run's existing SQLite worker. The projector reads at most 16 rows per source per request and preserves each source's order. Each source checkpoint, unique `(runId, origin, factId)` link, sequenced fact and its Run fence commit atomically. A repeated source identity keeps its earlier stream sequence. The public link digest covers the sanitized payload.

- Operation facts expose effect, visit, invocation and attempt IDs, effect state and disposition.
- Resource facts expose claim or cleanup state, target namespace, invocation, effect and attempt IDs, and a verified outcome when available.
- Parallel facts expose an opaque branch ID, branch revision, stage and visit IDs, selection, state, and applicable attempt IDs and disposition. The projector omits the original item key.

The public payload schemas omit command and input values, result bodies, paths, targets and free-text explanations. Linked facts carry the current Run projection at append time. A fact from an earlier visit keeps its source IDs and receives its own sequence after the latest committed Run event. Linked facts can follow a terminal Run event. A client using `--until-terminal` stops at that Run boundary, and a client following without that flag can observe later links.

The host, workspace instance, Run and generation in existing cursors are preserved. Native event sequences stay the same through the first link, and subsequent Run events continue in the shared sequence. A snapshot carries the Run projection and the materialized stream watermark. Resume from a previously applied cursor to recover retained source history. The existing subscription tail check picks up committed source rows even when no Run change wakes the stream.

`describe` advertises the `source` variant in the stream and page schemas. Clients with a fixed decoder that predates this variant require an update to read linked facts. The subscription methods, transport, ACK shape and schema version remain the same.

The existing pipeline store worker handles snapshot and page projection under the same workspace authorization as the subscription. [Pipeline lifecycle ADR](../configurable-pipelines-lifecycle-design.md)

## Verification

```sh
ORCA_BACKGROUND_LAUNCH=1 timeout 900 pnpm test src/main/runtime/rpc/server/runtime-rpc-pipeline-stream.test.ts --maxWorkers=2
ORCA_BACKGROUND_LAUNCH=1 timeout 900 pnpm test src/main/runtime/rpc/server/runtime-rpc-pipeline-source-stream.test.ts --maxWorkers=2
```

The fixture runs the local and paired runtime transports against a disposable SQLite journal. It disconnects a subscriber that stops acknowledging, replays strictly from its prior watermark, and recovers a committed terminal fact after dropping all live notifications. It checks the stable cursor, ordering, redaction, cross-host rejection and final snapshot.

The source fixture writes to all three source journals in a disposable SQLite file. It reopens the file, replays a duplicate source row, retrieves a delayed fact through the subscription tail check, and verifies cursor continuity, the terminal Run fence, payload redaction and scope refusals.
