# Native pipeline lifecycle and orchestration v3

**Status** · Proposed for maintainer review in GL-2. Current behavior is traced at source `5ccba200aa720e967204c45ad49e2aeac47d7301`, tree `e3964759f07b68236de7c8e07bc9efde307af4de`. The [v2 reference](reference/configurable-pipelines.md) describes the executable API. The stricter ownership guarantees and schema 3 below are proposed. [Upstream v2 draft](https://github.com/stablyai/orca/pull/50127)

## Decision

Keep the native pipeline state machine responsible for deciding which stage may run and which result, evidence and transition it accepts. Use native orchestration v3 whenever a stage assigns work to an agent. Native orchestration owns placement, worker authority, delivery, mailbox custody, Task and Dispatch transitions, stop and release. A process-only check or command has a pipeline invocation and effect receipt. Create native Tasks and Dispatches for supervised agent work. The existing stores commit independently. Recovery joins their facts by recorded identities and may stop before the next effect.

`systemCoordinator` lets the host hand work to an existing native worker without creating a coordinator Chat or terminal. It supplies workspace, executor choices, optional prompt decoration and a prepared hook. A normal coordinator owns a native Run mailbox and returns control after dispatch. A pipeline wakes on runtime events and reads the relevant journals. Both use the same worker lifecycle and native authority checks. The system owner needs durable enforcement before the expanded workflow contract can depend on mailbox and settlement isolation.

## Current execution and journal authority

| Fact or step                         | Authority and source anchors                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Definition, selection and admission  | Shared strict Zod [`PipelineV2Template`, `PipelineV2Definition`, `PipelineV2Stage`](../src/shared/pipelines/v2/pipeline-v2-contracts.ts) and [`compilePipelineV2`](../src/shared/pipelines/v2/pipeline-v2-compiler.ts) resolve `next`, validate stage IDs, routes and completion, and fingerprint the compiled definition. Pipeline SQLite owns `[projectId, id, version, digest]`, enabled status and creation receipt. [`PipelineV2Templates.publish/getVersion/resolve`](../src/main/runtime/pipelines/v2/pipeline-v2-templates.ts) preserve published bytes. [`admitPipelineV2`](../src/main/runtime/pipelines/v2/pipeline-v2-admission.ts) verifies the local Git project, exact enabled version, bounded context, configured checks and effective executors, then reserves a creation snapshot under the original request. [`preparePipelineV2Creation`](../src/main/runtime/pipelines/v2/pipeline-v2-workspace-creation.ts) returns the prior workspace on exact replay or holds an incomplete creation. [`PipelineRuntime.assertWorkspace`](../src/main/runtime/pipelines/pipeline-runtime.ts) pins project, workspace ID, instance, path and host.                                                                                                                                                                    |
| Pipeline stage, visit and invocation | Pipeline SQLite owns the run revision, visits, input/source revisions, invocation/session bindings, candidates, owner decisions, findings and events. [`PipelineController.advance/withInvocationLock`](../src/main/runtime/pipelines/pipeline-controller.ts) serialize this process's advancement and explicit recovery for one pipeline run. [`advancePipelineV2`](../src/main/runtime/pipelines/v2/pipeline-v2-execution.ts) captures source and, where required, a clean review commit, reserves `runId:invocation:N` under the current visit, checks definition enablement again and claims `pipeline-v2:<invocationId>` before an effect. [`PipelineV2Journal.command`](../src/main/runtime/pipelines/v2/pipeline-v2-journal.ts) checks revision, instance and request identity and writes state, event and receipt together. [`PipelineEffectJournal.claim/settle/launchReceipt`](../src/main/runtime/pipelines/pipeline-effect-journal.ts) own the effect claim and returned launch receipt.                                                                                                                                                                                                                                                                                                                           |
| Native Run, Task and Dispatch        | [`pipelineV2WorkerPorts`](../src/main/runtime/pipelines/v2/pipeline-v2-worker-adapter.ts) creates a new unbound native Run per agent invocation, even for reuse. It passes empty `from`, no Task dependencies, and a `SystemWorkerCoordinator` to [`startLocalWorker`](../src/main/runtime/rpc/methods/orchestration/worker/start/local-worker-start.ts). [`resolveDispatchCreator`](../src/main/runtime/rpc/methods/orchestration/runs/dispatch-creator.ts) supplies the internal system root. [`createLocalWorkerStartDispatch`](../src/main/runtime/rpc/methods/orchestration/worker/start/local-worker-start-dispatch.ts) calls `createStartingWorkerDispatch` with the native Run, a Task and an attempt in the local native journal `orchestration.db`. Native Dispatch rows own Task/Run IDs, current status, authority and incarnation. The pipeline binding stores the exact Dispatch and session, so the native Task and Run are located through that Dispatch. Pipeline run, visit and invocation have separate IDs. A reused session can carry successive Dispatches, each with its own authority.                                                                                                                                                                                                                 |
| Prepare before delivering            | `startLocalWorker` checks placement, session claims and readiness, then `bindTerminal` calls `prepareStartingWorkerAuthority` before [`bindSystemWorkerCoordinator`](../src/main/runtime/rpc/methods/orchestration/worker/system-worker-coordinator.ts), which keeps a terminal open where applicable and awaits the pipeline `prepared` hook. [`bindPipelineV2Invocation`](../src/main/runtime/pipelines/v2/pipeline-v2-invocations.ts) records Dispatch, session kind and ID, compatibility key and available pane/terminal identity. [`deliverAndSettleWorkerStartReadiness`](../src/main/runtime/rpc/methods/orchestration/worker/start/readiness/worker-start-readiness-settlement.ts) then hands over and returns readiness evidence. A crash before the binding can leave a native start and an unresolved pipeline effect. A crash after it but before the receipt can leave a binding with delivery still unknown.                                                                                                                                                                                                                                                                                                                                                                                                    |
| Chat delivery and response           | The v2 adapter requires structured mode for Chat. `taskOnly` selects the task text in [`deliverWorkerDispatchPreamble`](../src/main/runtime/rpc/methods/orchestration/worker/start/readiness/deliver-worker-dispatch-preamble.ts). The adapter requires a ready receipt with `clientMessageId`, stored in the pipeline effect receipt as `responseMessageId`. The native Chat conversation journal owns submission acceptance, accepted sequence, root turn, turn outcome and final assistant response row and text. [`pipelineV2ResponsePorts.response`](../src/main/runtime/pipelines/v2/pipeline-v2-response-ports.ts) reads the pinned operation window, refuses later sent input and requires observable work at rest. [`readPipelineV2Response`](../src/main/runtime/pipelines/v2/pipeline-v2-response.ts) requires exactly one accepted send and its matching normal root turn. Another turn, provider failure, cancellation, malformed output and unknown transport remain distinguishable. [`parsePipelineV2Result`](../src/main/runtime/pipelines/v2/pipeline-v2-result-parser.ts) parses stage output. The bounded response observation in pipeline status is a projection linked to the original journal rows.                                                                                                     |
| Chat result and settlement           | [`completePipelineV2Response`](../src/main/runtime/pipelines/v2/pipeline-v2-response-execution.ts) validates evidence and declared outcome, reads current source/review commit and records the response observation. [`submitPipelineV2Invocation`](../src/main/runtime/pipelines/v2/pipeline-v2-invocations.ts) pins active invocation, Dispatch, input revision, session and source, then saves a fingerprinted candidate. `completeResponse` checks the structured assignee and calls native `settleWorkerReport` directly. The pipeline settles the invocation after the native write, or records interruption if it has a confirmed non-result and no candidate. The ordinary model prompt needs no mailbox check or `worker_done`. A valid `status: result` may still carry a rejecting business outcome. A valid `status: blocked` enters a hold.                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Terminal and legacy result           | v2 terminal mode keeps the worker preamble with `pipeline context` and `pipeline submit --api-version 2`. [`pipeline.v2.submit`](../src/main/runtime/rpc/methods/pipelines/pipeline-v2-worker-methods.ts) and [`callerDispatch`](../src/main/runtime/rpc/methods/pipelines/pipeline-caller-dispatch.ts) require host-attested active Dispatch and workspace before candidate submission, check source and applicable review/file evidence, and replay an exact receipt. The worker sends attested `worker_done` through native orchestration. An active v2 invocation without `responseMessageId` follows the retained report protocol, including pre-pin Chat receipts. V1 uses [`pipelineWorkerPorts`](../src/main/runtime/pipelines/pipeline-worker-adapter.ts), [`pipeline.submit`](../src/main/runtime/rpc/methods/pipelines/pipelines.ts) and [`PipelineController.submit/runStage/reconcile`](../src/main/runtime/pipelines/pipeline-controller.ts). V1 can store its artifact and route on submit, with the controller waiting for prior native settlement before further work. The v1 adapter supplies an unbound system Run and native worker preamble. In v2 the candidate and native settlement are both needed before the pipeline routes. See the settlement gap below for exactly what the current read proves. |
| Native checks                        | [`executeChecks`](../src/main/runtime/pipelines/v2/pipeline-v2-execution.ts) binds a synthetic `dispatchId = invocationId` and `runtime-checks` session. The runtime calls [`runPipelineChecks`](../src/main/runtime/pipelines/pipeline-evidence.ts) with owner-configured program and argv from the frozen project snapshot through `@orca/process-host`. `checkCategory` requires one known process result for each specified ID, checks exit and timeout, and treats incomplete evidence as unknown. Current source must match after the processes end. A process receipt, the check evidence candidate and pipeline settlement are separate writes. A failed check can take a declared repair route. No native Run or mailbox is needed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Pipeline acceptance                  | [`settlePipelineV2Invocation`](../src/main/runtime/pipelines/v2/pipeline-v2-invocations.ts) records blocked or owner-wait states, or sets `acceptedCandidateId` and follows a compiled edge. [`decidePipelineV2Candidate`](../src/main/runtime/pipelines/v2/pipeline-v2-decisions.ts) uses the pinned candidate/digest/source and owner decision. [`followPipelineV2Target`](../src/main/runtime/pipelines/v2/pipeline-v2-routing.ts) keeps visits and handoffs distinct and enforces selected re-entry limits. [`evaluatePipelineV2SourceEvidence/evaluatePipelineV2Completion`](../src/main/runtime/pipelines/v2/pipeline-v2-completion.ts) require current checks, selected review and clean source for `reviewed_source`. [`pipelineSourceRevision/pipelineReviewCommit`](../src/main/runtime/pipelines/pipeline-evidence.ts) read HEAD, actual source bytes and relevant index state. A pipeline read or a native Task result alone cannot certify business success.                                                                                                                                                                                                                                                                                                                                                      |

### Wakeup, mailbox and settlement

Ordinary orchestration creates a Run bound to caller pane/session identity through [`createBoundRun`](../src/main/runtime/rpc/methods/orchestration/runs/runs.ts). Native `worker_done` goes to its live creator Dispatch or `run:<id>`, via [`dispatchReportMailbox`](../src/main/runtime/orchestration/workers/reports/dispatch-report-mailbox.ts) and [`orchestration.send`](../src/main/runtime/rpc/methods/orchestration/messaging/send-methods.ts). [`sendPointToPointMessage`](../src/main/runtime/rpc/methods/orchestration/messaging/send-point-to-point.ts) checks lifecycle authority, commits worker mail, settlement and mutation receipt together, then nudges [`OrchestrationMailboxNotificationCoordinator.notifyMessageArrived`](../src/main/runtime/orchestration/mailbox/notifications/mailbox-notification-coordinator.ts). Native delivery can wake a Chat or send a terminal pointer. An already registered consuming waiter can take delivery ahead of push. [`checkRunMailbox`](../src/main/runtime/rpc/methods/orchestration/messaging/check-run.ts) checks the current consumer and its generation before taking mail. [`takeMailboxDelivery`](../src/main/runtime/orchestration/db/messages/role-mailbox-delivery.ts) acknowledges a plain take. A script using the bound coordinator's identity competes with the actual coordinator. Native `inbox` is a history read. [Orchestration v3](https://github.com/stablyai/orca/pull/36137)

For the pipeline, [`PipelineRuntime.wake/pump`](../src/main/runtime/pipelines/pipeline-runtime.ts) subscribes to native `crewChanges`, receives explicit wakes on pipeline mutations/setup/restart and coalesces scheduling. [`onSessionStatusChanged` in workspace process listing](../src/main/runtime/workspaces/process-listing/workspace-process-listing.ts) publishes Chat status onto `crewChanges`. [`pumpPipelineV2`](../src/main/runtime/pipelines/v2/pipeline-v2-runtime.ts) reads pending runs and lets `advancePipelineV2` read the pinned Chat response or the exact native Dispatch. It advances by revision and runnable state. There is no `check`, wait or mailbox acknowledgment on this code path. Unbound system Runs have no ordinary coordinator to wake. A terminal report or native escalation can still be stored in the Run mailbox. Native status/stop reporters, including [`chatWorkerTurnStopReporter`](../src/main/runtime/orchestration/workers/turn-stops/chat-worker-turn-stops.ts), are separate from pipeline response acceptance. The crew/status event is a hint. The deciding fact is read from its journal. Validate start-to-accept wakeup in the full app because isolated fixtures can drive advancement explicitly.

The following paths keep the stronger guarantee open at the traced source:

1. **A separate local caller can acquire the unbound native Run.** [`orchestration.runUse`](../src/main/runtime/rpc/methods/orchestration/runs/runs.ts) requires a usable local pane/session and the Run ID. [`bindRun`](../src/main/runtime/orchestration/db/runs/run-binding.ts) fences peer/legacy bindings and the target Run's own worker, but the pipeline-created Run is an ordinary unbound, non-legacy local row. An eligible unrelated caller can bind it, increment the generation and then take `run:<id>` through `orchestration.check`. An explicit consuming check from an unrelated caller without this binding fails through [`resolveRunScope`](../src/main/runtime/rpc/methods/orchestration/runs/run-scope.ts). A bound caller can also enter coordinator paths, such as [`taskUpdateAccess`](../src/main/runtime/rpc/methods/orchestration/access/run-access-rules.ts). [`updateTaskStatus`](../src/main/runtime/orchestration/db/tasks/task-status-transition.ts) does guard terminal status updates while a supervised worker is active. Binding still changes custody and exposes coordinator operations. Worker Dispatch mail remains governed by its own authority.
2. **Task-only Chat has competing completion entry points.** `taskOnly` changes delivery text. [`workerReportRefusal`](../src/main/runtime/orchestration/workers/reports/worker-report-admission.ts) requires current process authority where applicable and refuses a report during stop, but has no pipeline result-origin rule. An attested Chat assignee with access to `orchestration.send` and the active Task/Dispatch can submit `worker_done` through [`reconcileLifecycleMessage`](../src/main/runtime/orchestration/workers/lifecycle/lifecycle-reconciliation.ts). This and the pipeline observer converge on [`settleWorkerReportInTransaction`](../src/main/runtime/orchestration/db/dispatch-context/worker-report-settlement.ts). The native transaction guards active state, Task lineage and competing attempts. Its duplicate path compares terminal statuses, so an earlier same-verdict report with a different body can satisfy the observer's settlement call. Opposing verdicts normally cause a hold through `pipeline_response_settlement_unconfirmed` instead of two successful writes. Stop is a separate lifecycle operation. Rejected, stopped, superseded and unknown facts need explicit handling. For v2 terminal/unpinned Chat, [`pipelineWorkerPorts.settled`](../src/main/runtime/pipelines/pipeline-worker-adapter.ts) currently tests `completed`, `failed` or `circuit_broken` without verifying report provenance or verdict. An active submitted candidate plus a generic terminal state can be enough for that branch to advance. The verdict matrix below specifies the required terminal and historical behavior.

3. **A missing response pin conflates two protocols.** `advancePipelineV2` selects the Chat observer only when the pipeline launch receipt supplies `responseMessageId`. Existing pre-pin Chat and a newly prepared Chat whose launch acknowledgment was lost can otherwise reach the same generic terminal-status read. The public worker submit authenticates the active Dispatch and checks source but does not select by response protocol. A submitted candidate can conflict with the observer even when `worker_done` is never sent. [Current pump](../src/main/runtime/pipelines/v2/pipeline-v2-execution.ts) · [Current submit](../src/main/runtime/rpc/methods/pipelines/pipeline-v2-worker-methods.ts)

### Pause, stop, restart and lost replies

- `pipeline.v2.pause/resume` controls scheduling and owner wait state. An in-flight observation may still settle while paused, and owner gates stay pinned. There is no v2 pipeline cancel API here. Native `orchestration.workerStop` goes through [`stopWorkerAndHelpers`](../src/main/runtime/rpc/methods/orchestration/worker/worker-stop.ts) and [`stopSingleWorker`](../src/main/runtime/rpc/methods/orchestration/worker/stop/single-worker-stop.ts) for the exact Dispatch. Native authority, process identity, custody and helper lineage determine which worker resources it can stop. A structured stop can remain pending or unknown. Terminal retirement, loss of contact and assignment fencing alone do not prove exit or effect reversal. Native check timeout/termination is observed through its process result. Future pipeline cancellation should fence new launches and result acceptance, request the existing native stop or process/operation cancel for each owned live attempt, and report the stop and cleanup receipts separately. Hold unknown external effects after stop.
- Native recovery restores restart authority and surviving PTY identities through [`legacy-worker-runtime-recovery.ts`](../src/main/runtime/orchestration/terminal-authority/legacy-worker-runtime-recovery.ts) and [`startup-worker-authority-restore.ts`](../src/main/runtime/orchestration/terminal-authority/startup-worker-authority-restore.ts). Persisted Run/mail/Dispatch rows survive process memory, and an attested remint can recover the same worker. Native [`orchestration.requestShow`](../src/main/runtime/rpc/methods/orchestration/runs/mutation-request-show.ts) and worker/task inspection resolve native operations by exact IDs. A stale or unverifiable start remains held. The in-process worker adapter does not make its internal start a public orchestration mutation with a caller-supplied retry ID.
- [`restorePipelineRuntime`](../src/main/runtime/pipelines/pipeline-runtime.ts) opens an existing pipeline journal, restores setup observation, runs [`restorePipelineV2`](../src/main/runtime/pipelines/v2/pipeline-v2-recovery.ts) and wakes the pump. The existing startup uses the completion flag and submitted candidate. It marks a visit interrupted if the flag is set and the candidate is missing. The flag alone leaves [a check recovery gap](#separate-check-recovery-fix-required). A reserved invocation with an already claimed effect cannot claim it again. A known agent binding uses the same Dispatch and, if pinned, the same Chat send. A lost handover reply without a response pin or trustworthy receipt leaves the delivery effect unresolved. Never infer ownership from the Run objective or start another agent to fill that gap.
- [`PipelineStoreWorkerClient`](../src/main/runtime/pipelines/pipeline-store-worker-client.ts) serializes SQLite work through its store worker. A lost worker/RPC reply can follow a committed write. Inspect `pipeline.v2.receipt`, creation receipt, effect receipt and exact pinned journal identities or replay the same request and revision. A new request ID means a new operation. [`pipeline-v2-recovery-methods.ts`](../src/main/runtime/rpc/methods/pipelines/pipeline-v2-recovery-methods.ts) takes the invocation lock. [`readPipelineV2ResponseRecovery/finishPipelineV2ResponseRecovery`](../src/main/runtime/pipelines/v2/pipeline-v2-response-recovery.ts) re-read the response and source/commit, persist or match the candidate, complete the native write and settle paused. The same native settlement may already have committed when pipeline settlement did not. [`reconcilePipelineV2Invocation/retryPipelineV2Visit`](../src/main/runtime/pipelines/v2/pipeline-v2-reconciled-state.ts) keep the original invocation and permit a bounded new visit only after definite blocking or interruption and when no unresolved active invocation/session input remains. Owner decisions are independent of replay.

### Required native ownership and settlement guard

Independent review of `ee6e628a2dea52caa5d8035dc583f9ca748cf31a` (Orca `msg_7213027c6481`, Dispatch `ctx_c6f5ecfcf807`) confirmed the normal runtime path and requested changes. The following are acceptance criteria for the separate guard branch. The two counterexamples below cover the current unguarded source.

- **Mailbox custody** · Atomically write a durable system owner and exact pipeline link when native Run creation commits. Check it before any bind, delivery creation, take or acknowledgment, including explicit selectors, compatibility paths, native push, reissue and receipt replay. Check the same owner for coordinator mutations, including Task operations, reassignment and Run reset. Refuse before changing generation, routing or mail state, creating a receipt, or returning a prior delivery to an unauthorized reader. Keep worker Dispatch mail and the ordinary coordinator's own delivery paths. Review authorization for raw read-only diagnostics separately from status inspection. The native owner may be a typed Run field or a related native row written and checked in the same transactions. Confirm schema upgrade, rollback and partial start behavior before choosing storage. A cross-database pipeline lookup leaves a gap at native creation and cannot authorize a native transaction. [Run binding](../src/main/runtime/orchestration/db/runs/run-binding.ts) · [Run delivery and acknowledgment](../src/main/runtime/orchestration/db/runs/run-delivery.ts)
- **One settlement origin** · Persist protocol, invocation and attempt with the native Dispatch before delivery. On an observer-only Dispatch the origin is the host's pinned Chat observer. Public `pipeline.v2.submit` and generic `worker_done` cannot submit or settle its result, even as the attested assignee. All native writers, including compatibility and federation, check authority, origin, stop state and stale assignment/attempt before the duplicate fast path. A replay is valid only for the exact recorded identity: invocation/attempt/Dispatch, session, accepted message, root turn, response item, candidate digest and verdict, or the same pinned, confirmed interruption observation. Atomically record the identity with native settlement. Use the same typed read for pump and explicit reconciliation. Native stop records an interruption or uncertainty; it supplies no result. [Current worker submit](../src/main/runtime/rpc/methods/pipelines/pipeline-v2-worker-methods.ts) · [Current settlement](../src/main/runtime/orchestration/db/dispatch-context/worker-report-settlement.ts) · [Native stop](../src/main/runtime/orchestration/db/worker-dispatch/worker-dispatch-stop.ts)
- **Compatibility and native launch acknowledgment** · The prepared protocol pin identifies observer-only Chat even if the process crashed after binding and before the launch receipt returned. Recover the exact accepted send from durable native delivery evidence when possible and hold when the effect or send identity is unknown. A missing receipt never selects a different protocol. Admit historical pre-pin Chat on the attested report path only when durable records establish that historical protocol. Keep ordinary coordinator/manual Tasks and historically supported v1 semantics, including v1 pipeline artifact routing on submit and its native sequencing gate. Test v1 independently from the stricter v2 rules below. Reopen and prove exact authority for kept-open reuse, restart and migration. Do not derive authority from objective text, null binding, caller-provided `taskOnly` or liveness. [Current fallback](../src/main/runtime/pipelines/v2/pipeline-v2-execution.ts) · [V1 controller](../src/main/runtime/pipelines/pipeline-controller.ts)

For v2 terminal and confirmed historical pre-pin Chat, a typed native report read must prove the source, exact Dispatch/Task, matching invocation/attempt and active binding, and explicit worker verdict. New report-backed invocations pin the submitted candidate digest in `worker_done` when a candidate exists. A proven historical protocol without a digest can match only if the journal identifies one matching, attested submission before the report for the same binding. Otherwise hold. The table specifies how that fact combines with the submitted candidate. Apply source, evidence and owner gates after native verification.

| Native fact for the pinned binding                                                 | Submitted candidate                                          | Pipeline disposition                                                                                                 |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| Matching authoritative report, `succeeded`                                         | Valid `status: result` or `status: blocked`                  | Accept only the declared result or blocked disposition under pipeline policy after verifying the candidate identity. |
| Matching authoritative report, `succeeded`                                         | No candidate, different binding or conflicting candidate pin | Hold for missing or conflicting evidence. No success or downstream effect.                                           |
| Matching authoritative report, `failed`                                            | Any                                                          | Retain failure and any candidate for diagnosis. Do not accept the candidate.                                         |
| Confirmed stop, circuit break or superseded attempt                                | Any                                                          | Retain the distinct interruption/fence fact. No acceptance. A retry requires the corresponding proof and policy.     |
| Unconfirmed stop/start, absent report provenance or incompatible historical record | Any                                                          | Hold for reconciliation. Neither a terminal Dispatch status nor candidate alone authorizes continuation.             |

### Separate check-recovery fix required

The independent review confirmed this gap by source inspection. [`executeChecks`](../src/main/runtime/pipelines/v2/pipeline-v2-execution.ts) can write `{processComplete:true, category:"unknown"}` before the caller marks the invocation uncertain. [`PipelineEffectJournal.completedCheck`](../src/main/runtime/pipelines/pipeline-effect-journal.ts) reads only the boolean. If the runtime stops between those writes, [`restorePipelineV2`](../src/main/runtime/pipelines/v2/pipeline-v2-recovery.ts) can mark the visit interrupted and [`retryPipelineV2Visit`](../src/main/runtime/pipelines/v2/pipeline-v2-reconciled-state.ts) can open a new visit from that false completion proof. Explicit [`pipeline.v2.reconcile`](../src/main/runtime/rpc/methods/pipelines/pipeline-v2-recovery-methods.ts) first calls [`readPipelineV2ResponseRecovery`](../src/main/runtime/pipelines/v2/pipeline-v2-response-recovery.ts) with a checks invocation and can parse its check receipt as a strict launch receipt before using the checks branch. The previous fixtures exercised missing receipts and recorded completed checks. Neither exercised an unknown-category receipt left by this crash window or the wrong decoder.

The coordinator owns a separate correcting commit after agreeing the shared recovery callsites with the native guard worker. Select a typed effect receipt from the recorded invocation kind before parsing. A checks receipt distinguishes `not_started`, proven `terminated` and `unknown`, retains category and evidence, and binds the effect and attempt. Treat missing, malformed and legacy ambiguous completion as unknown. Both restart and explicit reconciliation retain the hold for unknown with no fresh spawn and no transition to retry. A confirmed terminal process can settle only the matching candidate and source under policy. A new visit requires positive proof that the prior process terminated or that no effect occurred, plus the normal retry policy. Check launch receipt decoding remains isolated to agent launch. Exercise the gap after durable unknown receipt and before the hold write, and exercise both recovery entry points with known, missing, unknown and historical receipts.

## Versioned JSON contract for review

### Current executable contract and compatibility

The current API is `orca pipeline describe --api-version 2 --json` and `pipeline.v2.*`. The definition/template schema and engine version are both `2`. The pipeline journal component marker is `3`, independent of definition, API and orchestration versions. A v2 template has `schemaVersion`, `projectId`, `id`, `version`, `entryStageId`, `limits`, `completionPolicy` and `stages`. [`PipelineV2Template`](../src/shared/pipelines/v2/pipeline-v2-contracts.ts) is the input shape. `PipelineV2Definition` adds the compiler's `engineVersion` and `digest`. V2 `inputs` selects the task and prior stage IDs. Stage kinds are `agent` and `checks`. An agent specifies `executor`, `evidenceSchema`, `independent`, `ownerGate` and declared outcomes. A checks stage supplies `executor.checkIds` and `checkOutcomeMap`. [`PipelineV2Submission`](../src/shared/pipelines/v2/pipeline-v2-run-contracts.ts) and [`pipelineV2SubmitSchema`](../src/shared/pipelines/v2/pipeline-v2-submit-contract.ts) define results. The editable [`lightPipelineV2Preset`](../src/main/runtime/pipelines/v2/pipeline-v2-light-presets.ts) and [`pipeline-v2-seeds.ts`](../src/main/runtime/pipelines/v2/pipeline-v2-seeds.ts) supply v2 examples.

A current `generic` agent stage can return this `PipelineV2Submission` payload when its declared outcome is `done`. Chat provides it as the pinned response. A terminal wraps it in the attested submit mutation provided by `pipeline context`, which supplies the invocation/Dispatch, source, revision and instance pins.

```json
{
  "status": "result",
  "outcomeId": "done",
  "summary": "Inspection complete",
  "evidence": {
    "stage": "generic",
    "statement": "The requested path was inspected",
    "rationale": "The scope and observed facts are recorded",
    "files": []
  }
}
```

Keep legacy definitions and their digests byte-for-byte. In the present compiler [`pipelineV2Fingerprint`](../src/shared/pipelines/v2/pipeline-v2-fingerprint.ts) hashes the UTF-8 JSON of the parsed and compiled value, recursively sorting object keys and preserving array order. Do not re-emit old definitions through a new compiler or materialize omitted defaults. Current `reviewed_source.reviewRequirements[]` applies omitted `independent` and `freshSession` as `true` and `true` at meaning/validation time. An explicit `false` selects a weaker guarantee. `evidenceSchema: review` chooses result shape. Stage independence separates review from implementation context, while a `fresh` session or `reuse` group chooses session lifetime. Independent review can reuse a compatible review-only group. Worktree or build isolation governs physical resources and is independent of all three settings. Preserve omitted finding policy/dispute semantics and separate `workflow_complete` from `reviewed_source`. [Legacy requirement resolver](../src/shared/pipelines/v2/pipeline-v2-review-policy.ts) · [Current reference](reference/configurable-pipelines.md)

### Proposed compiled envelope and compatibility

This ADR proposes schema major `3` and the capability names and revisions below. The public API major and mixed-version rollout remain decisions for review. In the executable v2 API the examples would be unsupported. V2 continues to use its existing fingerprint algorithm and persisted definition bytes. A v2 record is never rehashed, rewritten or implicitly admitted as this format.

A release has one lookup key `(schemaVersion, projectId, id, version)`. In this format `version` is a positive safe integer allocated within the first three fields. The index is unique by that tuple. Replay of a committed publish request returns its original release key and digest. A different digest for the same tuple is a conflict. The compiled envelope is the closed object `{body, digest}`. Its body contains exactly `key`, `pins` and `plan` as shown below. The registered operation envelope uses the same encoder and wrapper, with its own unique `(id, revision)` lookup. The definition digest covers the complete body, including resolved stable IDs, per-event edge order, schema and implementation pins, and registered operation digest. Draft metadata, publish timestamps and inferred host availability live outside that body.

The compiler emits the validated plan fields as written in the example. It resolves names to stable IDs, preserves declared array order, validates references and conditions, and emits every required field. Explicit default and null declarations remain part of the plan. It does not insert absent optional fields or normalize strings. A change in meaning requires a new published version and, when it changes how accepted bytes are interpreted, a new implementation revision. An incompatible format requires a negotiated schema major.

**Draft, preview and publish**

- Store a mutable draft by `(projectId, draftId)` and advance its `draftRevision` on a successful edit. Neither the draft ID nor revision is a release version. The draft declares the intended `releaseId`, plan, immutable compiler profile revision, and one explicit `(id, revision, digest)` per operation stage. The profile supplies the compiler and feature pins. The compiler verifies that the profile covers the plan. It emits those pins and the verified operation pins. The registry snapshot is an immutable index of reviewed manifest triples with digest `SHA256(canonical(snapshotBody))`. The compiler resolves all operation references against that one snapshot and validates each referenced manifest body against its digest. A different manifest with the same display name or a newer revision never satisfies the reference.
- Preview reads one immutable draft revision and registry snapshot, proposes the next version in the release namespace, and records a receipt binding draft identity/revision, profile revision, snapshot digest, proposed release key and compiled digest. Preview makes no release or effect claim. Publish takes that exact receipt, checks the caller's publish authority and current draft revision, revalidates the exact snapshot, profile, pins and current operation eligibility, and recompiles. The recompiled key and digest must match the receipt. In one publish transaction check the draft revision and version allocation again, then insert the uniquely keyed envelope and commit the publish receipt. If the draft or version changed, the snapshot is unavailable, or a grant or operation eligibility changed, refuse the publish and require a new preview. A newer registry snapshot can coexist with a still-valid reviewed one. A retry of the same committed publish request returns the same receipt without reallocating a version.
- The golden pair below uses JSON Pointer `/body/plan` of the compiled example as the authored plan value. That reference only avoids duplicating the plan in the fixture. The draft does not read compiled key, pins or digest. Resolve the immutable profile and operation reference in the fixture and assemble `body.key` from the draft project and release IDs, schema major and proposed version, `body.pins` from the profile pins plus resolved operation pins, and `body.plan` from the authored plan. Start with no released version for that key. Publish the preview once, then replay the same publish request. Expect one released envelope, version 1, and the same digest. A changed draft revision requires another preview, even if the plan bytes still match.

```json
{
  "draft": {
    "projectId": "fixture-project",
    "draftId": "draft-report",
    "draftRevision": 7,
    "releaseId": "report",
    "compilerProfile": "report-local@1",
    "planFixturePointer": "/body/plan",
    "operations": {
      "writeReport": {
        "id": "fixture.write-report",
        "revision": 1,
        "digest": "721589c38d0b6d056fde11017b3327df34235601a9c758a6c575f7764562fbc9"
      }
    }
  },
  "registrySnapshotBody": {
    "manifests": [
      {
        "id": "fixture.write-report",
        "revision": 1,
        "digest": "721589c38d0b6d056fde11017b3327df34235601a9c758a6c575f7764562fbc9"
      }
    ]
  },
  "compilerProfile": {
    "id": "report-local@1",
    "schemaVersion": 3,
    "pins": {
      "canonicalizer": "canonical-json@1",
      "schema": "pipeline-plan@1",
      "dataSchema": "data-schema@1",
      "bindings": "data-bindings@1",
      "router": "pipeline-router@1",
      "conditionEvaluator": null,
      "capabilities": { "model.pinnedChat": 1, "operation.argv": 1, "resource.fencedWrite": 1 }
    }
  },
  "expectedPreview": {
    "draftId": "draft-report",
    "draftRevision": 7,
    "compilerProfile": "report-local@1",
    "registrySnapshotDigest": "2b225cc686376d09735cf4aae2a6fcd1277e148d75823029dccaeac78265370a",
    "key": { "schemaVersion": 3, "projectId": "fixture-project", "id": "report", "version": 1 },
    "compiledDigest": "8891e272b0c55a7947850f2e8f95d5d184760ae9b81176e01b0523ad14f6d0db"
  }
}
```

**Canonical bytes for `canonical-json@1`**

1. Decode UTF-8 JSON and reject invalid Unicode scalar strings and duplicate decoded names before object construction. Accept JSON numbers only as integer tokens matching `-?(0|[1-9][0-9]*)` within −9007199254740991 through 9007199254740991 inclusive. Reject fraction and exponent tokens at input, as well as non-finite or non-integer values from in-process callers. Parse with an exact range check before converting to an IEEE-754 number. Serialize negative zero as `0` and all other integers in base ten without padding.
2. Encode objects by sorting decoded keys lexicographically by unsigned UTF-16 code unit, shorter prefix first. Emit each key and value directly in that order. In particular `"10"` precedes `"2"`. Rebuilding a JavaScript object and calling `JSON.stringify` on the whole object can reorder integer-like keys. Arrays retain their given order, including the order of edges. Encode booleans and null in lowercase.
3. Use UTF-8 with no BOM, whitespace or trailing newline. In strings escape quotation mark and backslash. Use the short JSON escapes for backspace, form feed, newline, carriage return and tab, and lowercase four-digit Unicode escapes for the other C0 controls. Emit remaining scalar characters literally, with no Unicode normalization and no slash escape.
4. Hash the canonical `body` bytes only with SHA-256 and encode 64 lowercase hex digits. At admission and resume resolve by the lookup tuple and verify the expected digest. Never resolve a suspended Run against a newer definition, schema, binding/evaluator revision or operation manifest. A new runtime epoch may resume a Run only if the execution host can provide the pinned semantics, operation artifacts and authorized targets.

Compact golden vectors for the encoder. The expected bytes columns omit a trailing newline.

```json
{
  "canonicalVectors": [
    {
      "input": "{\"b\":2,\"a\":1}",
      "bytes": "{\"a\":1,\"b\":2}",
      "sha256": "43258cff783fe7036d8a43033f830adfc60ec037382473548ac742b888292777"
    },
    {
      "input": "{\"2\":-0,\"10\":[2,1],\"a\":9007199254740991}",
      "bytes": "{\"10\":[2,1],\"2\":0,\"a\":9007199254740991}",
      "sha256": "4b3e3dfcf67de9ae46dbf4a5272b4c2f69e9e43efa1ef7863b41908ff1665103"
    },
    {
      "input": "{\"\uE000\":null,\"😀\":-9007199254740991,\"escape\":\"\\r/\"}",
      "bytes": "{\"escape\":\"\\r/\",\"😀\":-9007199254740991,\"\uE000\":null}",
      "sha256": "e8e68f54460e3dcc1c5b87e5371196ebb00e2745edb34c96c71a27bd8c670664"
    }
  ],
  "rejected": [
    "{\"n\":9007199254740992}",
    "{\"n\":-9007199254740992}",
    "{\"n\":1.0}",
    "{\"n\":1e0}",
    "{\"n\":1,\"\\u006e\":2}",
    "{\"n\":\"\\ud800\"}"
  ]
}
```

Discovery on the existing API surface advertises API/schema support, implementation revisions, target capability and required prerequisites on the execution host. The Run pins the envelope key and digest, data-schema and binding revisions, router and optional condition evaluator revisions, per-stage evidence protocol, operation IDs/revisions/digests and the resolved host/artifact identities. The host rechecks pins at admission, resume and before effects. Unsupported pins return a typed refusal, for example `{"code":"pipeline_contract_unsupported","at":"resume","kind":"evaluator","required":"typed-conditions@1"}`. Use the same structure for schema, capability, operation revision, artifact platform or target prerequisites, with the applicable `kind` and `required`. On resume, retain the existing Run and facts in a hold. Grant denial, digest mismatch and unknown effects have their own outcomes.

### Raw JSON ingress

Use the existing authenticated RPC envelope with one versioned inner string parameter `{ "codec": "canonical-json@1", "jsonText": "..." }` for each v3 definition, Run input, registry manifest and other canonicalized user payload. The current outer parser can decode that field as a string. Accept 1 through 262144 bytes of inner UTF-8 text, measured after decoding the outer JSON string and before tokenization. This excludes outer escaping and does not raise the transport's own size limit. Require Unicode scalar text, valid UTF-8 and no inner BOM. The shared tokenizing decoder checks decoded object names and numeric lexemes before constructing the normalized value. It accepts JSON whitespace on ingress and emits the canonical bytes defined above. Generic `JSON.parse`, numbers parsed by schema adapters, or parse-and-reserialize of the inner text would lose evidence needed for rejection. Use the existing v2 parser, schema and wire unchanged. [Current CLI object parse](../src/cli/pipelines/pipeline-input-json.ts) · [Current RPC outer parser](../src/main/runtime/rpc/server/runtime-rpc-request-admission.ts)

CLI stdin and input files forward the original payload text as that string after bounded strict UTF-8 decoding. The Chat observer supplies the selected normal response's original complete JSON response text and refuses truncated/reconstructed data. An operation's bounded stdout must decode as one UTF-8 JSON value under the same codec. At each boundary run the shared raw decoder before the relevant schema. A trusted in-process adapter can instead take a typed normalized JSON value through a separate internal entry point. It validates the value domain and schema, using scalar strings, dense arrays and plain object entries with safe integers. This entry point cannot establish the spelling of original tokens or recover duplicate names already discarded. It is for values constructed internally or carrying the output of the shared raw decoder. Untrusted ingress cannot use it.

Ingress golden on the existing RPC transport shape. Decode each outer `params`, forward its exact `jsonText` to the raw decoder and validate the fixture schema `{ "type": "object", "properties": { "n": { "type": "integer" } }, "required": ["n"], "additionalProperties": false }` after decoding. Both refused samples have values that an ordinary JSON parse can turn into valid integers. A refusal reaches neither durable admission nor spawn. The same inner strings from CLI input or complete Chat/stdout text get the same verdict before their own schema is applied.

```json
{
  "ingressCases": [
    {
      "params": { "codec": "canonical-json@1", "jsonText": "{\"n\":1}" },
      "decoded": { "n": 1 }
    },
    {
      "params": { "codec": "canonical-json@1", "jsonText": "{\"n\":1e0}" },
      "refusal": "invalid_number_token"
    },
    {
      "params": { "codec": "canonical-json@1", "jsonText": "{\"n\":1,\"\\u006e\":2}" },
      "refusal": "duplicate_key"
    }
  ]
}
```

### Schema, bindings and routing

- **Closed data dialect** · `data-schema@1` is the following JSON Schema 2020-12 subset: `type` for object, array, string, integer, boolean or null, or an array of distinct such types, plus `properties`, `required`, `additionalProperties:false`, single-schema `items`, `minItems`/`maxItems`, `minLength`/`maxLength`, integer `minimum`/`maximum`, `enum`, `const` and local `$ref`. All object schemas are closed and `required` is a subset of properties. A schema with `$ref` has no siblings. Every definition schema resolves `#/$defs/<id>` against the same `plan.$defs`, including refs reached through another ref. No external, nested or cyclic refs. The operation manifest uses inline schemas and the same value rules. The schema validates run input, every bound stage input, candidate output and final export. Runtime admission validates operation input/output compatibility. No schema keyword supplies a default.
- **Bindings** · `data-bindings@1` maps named keys from `runInput` or `acceptedStage` output. An accepted-stage binding must specify `visit: "causalLatest"`. Walk backward along the current visit's recorded predecessor links, starting with its immediate predecessor. For run exports start with the accepted visit that selected the terminal edge. Take the first accepted visit of the named stage and read the named key from that visit only. This remains the rule when an earlier visit of the stage had a key that the selected visit omitted. Pin the selected visit, invocation, candidate and output digest in resolved input and decision records. For required inputs/exports without a default, publication must prove that every reachable route has such a visit supplying a schema-required key. A route that bypasses the producer, including failure or re-entry routes, fails compilation on that binding. Optional keys can be absent on a route. No global lookup or fallthrough to an earlier artifact.
- **Missing/null/default** · Missing is absence of the named key or accepted visit. Explicit null is a value and is legal only under the destination schema, including operation compatibility. A binding's own optional `default` applies only to missing and must satisfy the destination schema at publish time. The decision evidence records whether a value came from the source, default or missing. Omit an optional missing destination key with no default. A required missing value holds before effect. No coercion is applied.
- **Edges** · Stable edge IDs are unique across the definition. Evaluate only edges for the recorded event class (`accepted` or proved `failed`) in array order. An unconditional edge has no `when` and must be last in its class. Under `typed-conditions@1`, predicates are `present`, `eq` (type-strict scalar equality) and `ge` (integer comparison), over a key of this visit's recorded output. `present` tests key presence, including null. A comparison with a missing operand yields `missing`; stop at that edge and hold before a later unconditional edge. If the value has a type outside a predicate's domain, reject the predicate at compile time against the allowed schema. An `eq` value with a different scalar type compares false without coercion. Proved `failed` has its own edges and cannot read candidate output. A blocked prerequisite, denied grant or claim and owner wait are holds. Interrupted work and unknown effects also stay outside edge evaluation. An execution failure with unknown effects cannot produce the proved `failed` fact. No matched edge on `accepted` holds with `no_edge`, while no matched edge on proved `failed` ends failed.
- **End and repeat** · Enter `entryStageId` and increment its visit count. An edge target names either a stage or a terminal state. Proved failure may explicitly route to a repair stage or end failed. An accepted stage can route to an explicit rejecting terminal edge. Only an accepted event can end completed, after validation of exports and completion policy. Each entry, including an authorized retry, consumes the persisted per-stage visit limit and total `maxVisits`. Exceeding either holds with `visit_limit` before reservation or effect. Acknowledgment or transport replay for the same visit consumes no new visit. Runtime revisions, clocks and randomness influence decisions only through recorded facts.
- **Durable decision** · In one pipeline transaction, write the accepted, failed or hold fact, exact Run revision and evaluator pins, current visit and candidate identities with response/evidence and output digests, ordered tested edges and predicate dispositions, bound source visit/candidate/output digests, and chosen edge, terminal outcome or hold reason. Use an explicit no-output marker on proved failure. Then reserve a next visit from this record. On recovery make the same decision from the pinned ordered facts or replay the committed decision, with no new I/O for those inputs.

**Failure routing golden** · Start `writeReport` with this extra edge and a reachable `repair` stage. Inject the typed fact before effect and inspect the durable decision for the current visit. Only the control case has proved failure. Asserting zero repair visits as well as zero repair spawns catches a scheduler that reserves the repair stage early.

```json
{
  "failureRouting": {
    "stageId": "writeReport",
    "edges": [{ "id": "repair-write", "on": "failed", "to": { "stageId": "repair" } }],
    "cases": [
      {
        "fact": { "state": "blocked", "reason": "claim_conflict" },
        "expected": { "hold": "blocked", "edge": null, "repairVisits": 0, "repairSpawns": 0 }
      },
      {
        "fact": { "state": "unknown", "reason": "effect_unknown", "execution": "failed" },
        "expected": { "hold": "unknown", "edge": null, "repairVisits": 0, "repairSpawns": 0 }
      },
      {
        "fact": { "state": "interrupted", "reason": "runner_stopped" },
        "expected": { "hold": "interrupted", "edge": null, "repairVisits": 0, "repairSpawns": 0 }
      },
      {
        "fact": { "state": "failed", "reason": "assertion_failed", "effect": "not_applied" },
        "expected": { "edge": "repair-write", "nextStage": "repair" }
      }
    ]
  }
}
```

### Model evidence and guarantees

`pinned-chat@1` provides the sole model evidence origin. Accept the exact normal root turn for the prepared Dispatch and accepted send, with current authority, approved completion evidence, validated typed output and the policy's owner decisions. Save the response identity and candidate digest. A valid response body cannot substitute for a verified provider/journal outcome. Treat evidence schema, review independence, session policy and workspace isolation as separate choices. A stage declaring `independent: true` must use a session distinct from implementation context and obey the existing reuse compatibility checks. `session.kind: "fresh"` requires a new compatible session. `reuse` requires an explicit group ID and matching effective executor/context policy. Reusing an independent review-only group does not satisfy a fresh-session guarantee. The first capability accepts only `workspaceIsolation: "reuseRunWorkspace"` and `completionPolicy: "workflow_complete"`. Reject `reviewed_source` or another isolation policy as typed unsupported, even if the plan runs a trusted check. V2 reviewed-source guarantees and the omitted `independent`/`freshSession` defaults of true/true stay in the v2 contract.

At admission resolve and durably pin the effective provider, model ID, permission mode and the session capabilities required by the evidence protocol, including surface, structured-host/turn receipts and tool policy where relevant. Record the reuse compatibility key and effective authorization scope. Resume from these same pins, even when defaults or user settings have changed. Recheck current availability and authority. If the pinned executor/capabilities are unavailable or permissions are revoked, hold with the applicable typed refusal. Never recompute a previously accepted decision or widen permissions from changed settings. For the resume fixture, admit with default model resolving to `fixture-model-a` and permission `own`. Change defaults to `fixture-model-b` and `ask` after admission. With the admitted executor still authorized and available, resume must report `fixture-model-a` and `own` with the same session capability pins. With `fixture-model-a` unavailable, expect `pipeline_contract_unsupported` at `resume`, without creating a new attempt.

### Compiled example without GL-5

The fixture admits `{ "reportId": "r1" }` into an isolated workspace authorized for the registered operation below. Feed `{ "text": "ok", "severity": 2 }` as the accepted model output, using the pinned response protocol in a runtime integration fixture. The unconditional edge `write` advances from `assess` to `writeReport`. The stage takes `reportId` from run input and `text` from the causal `assess` output. The acceptance of the fenced report write selects `finished`, exports `{ "reportId": "r1" }` and completes. Severity may also be absent or null. The same edges apply on this plan. A proved write failure ends failed. Missing required text rejects the model output before selecting an edge.

```json
{
  "body": {
    "key": { "schemaVersion": 3, "projectId": "fixture-project", "id": "report", "version": 1 },
    "pins": {
      "canonicalizer": "canonical-json@1",
      "schema": "pipeline-plan@1",
      "dataSchema": "data-schema@1",
      "bindings": "data-bindings@1",
      "router": "pipeline-router@1",
      "conditionEvaluator": null,
      "capabilities": { "model.pinnedChat": 1, "operation.argv": 1, "resource.fencedWrite": 1 },
      "operations": {
        "writeReport": {
          "id": "fixture.write-report",
          "revision": 1,
          "digest": "721589c38d0b6d056fde11017b3327df34235601a9c758a6c575f7764562fbc9"
        }
      }
    },
    "plan": {
      "$defs": {
        "reportId": { "enum": ["r1", "r2"] },
        "text": { "type": "string", "minLength": 1, "maxLength": 128 },
        "reportKey": {
          "type": "object",
          "properties": { "reportId": { "$ref": "#/$defs/reportId" } },
          "required": ["reportId"],
          "additionalProperties": false
        }
      },
      "inputSchema": { "$ref": "#/$defs/reportKey" },
      "outputSchema": { "$ref": "#/$defs/reportKey" },
      "outputs": {
        "reportId": {
          "from": "acceptedStage",
          "stageId": "writeReport",
          "visit": "causalLatest",
          "key": "reportId"
        }
      },
      "workspaceIsolation": "reuseRunWorkspace",
      "completionPolicy": "workflow_complete",
      "entryStageId": "assess",
      "maxVisits": 2,
      "stages": [
        {
          "id": "assess",
          "kind": "model",
          "maxVisits": 1,
          "inputs": { "reportId": { "from": "runInput", "key": "reportId" } },
          "inputSchema": { "$ref": "#/$defs/reportKey" },
          "outputSchema": {
            "type": "object",
            "properties": {
              "text": { "$ref": "#/$defs/text" },
              "severity": { "type": ["integer", "null"], "minimum": 0 }
            },
            "required": ["text"],
            "additionalProperties": false
          },
          "executor": {
            "agent": "codex",
            "model": { "kind": "default" },
            "session": { "kind": "fresh" }
          },
          "independent": false,
          "evidenceProtocol": "pinned-chat@1",
          "prompt": "Return a short observation about the requested fixture report as text and optionally severity.",
          "acceptance": { "ownerGate": false },
          "recovery": { "unknown": "reconcile", "interrupted": "ownerRetry" },
          "edges": [{ "id": "write", "on": "accepted", "to": { "stageId": "writeReport" } }]
        },
        {
          "id": "writeReport",
          "kind": "operation",
          "maxVisits": 1,
          "target": { "namespace": "fixture.report", "selector": "runWorkspace" },
          "inputs": {
            "reportId": { "from": "runInput", "key": "reportId" },
            "text": {
              "from": "acceptedStage",
              "stageId": "assess",
              "visit": "causalLatest",
              "key": "text"
            }
          },
          "inputSchema": {
            "type": "object",
            "properties": {
              "reportId": { "$ref": "#/$defs/reportId" },
              "text": { "$ref": "#/$defs/text" }
            },
            "required": ["reportId", "text"],
            "additionalProperties": false
          },
          "outputSchema": { "$ref": "#/$defs/reportKey" },
          "acceptance": { "ownerGate": false },
          "recovery": { "unknown": "reconcile", "interrupted": "ownerRetry" },
          "edges": [{ "id": "finished", "on": "accepted", "to": { "end": "completed" } }]
        }
      ]
    }
  },
  "digest": "8891e272b0c55a7947850f2e8f95d5d184760ae9b81176e01b0523ad14f6d0db"
}
```

### GL-5 condition fixture

Use the complete compiled example as input to the fixture transformation below. Change the lookup version to `2`, add capability `router.typedConditions: 1`, pin `conditionEvaluator: "typed-conditions@1"`, and replace only the `assess` edges with `assessEdges`. Narrow `assess.outputSchema.properties.severity.type` to `"integer"`, recompile and hash the resulting body. The base transformed example has the `compiledDigest` below. Fixture variants are unpublished compilations. All cases start at `assess` with run input `{ "reportId": "r1" }`. A hold or failed end starts no operation. The case named `no-edge` makes a separate test plan with the final unconditional edge removed.

```json
{
  "compiledDigest": "31f03861ade2c95d722b143c8551170e79eb2a2285d4642d87c7c3e869641095",
  "assessEdges": [
    {
      "id": "write-high",
      "on": "accepted",
      "when": { "op": "ge", "key": "severity", "value": 2 },
      "to": { "stageId": "writeReport" }
    },
    { "id": "end-low", "on": "accepted", "to": { "end": "failed" } }
  ],
  "cases": [
    { "output": { "text": "ok", "severity": 2 }, "edge": "write-high", "nextStage": "writeReport" },
    { "output": { "text": "ok", "severity": 1 }, "edge": "end-low", "terminal": "failed" },
    { "output": { "text": "ok" }, "edge": null, "hold": "missing", "at": "write-high" },
    { "output": { "text": "ok", "severity": null }, "compileRefusal": "nullable_ge_operand" },
    {
      "variant": "no-edge",
      "output": { "text": "ok", "severity": 1 },
      "edge": null,
      "hold": "no_edge"
    }
  ]
}
```

The `nullable_ge_operand` case omits the narrowing and rejects the plan for every input. To verify null and missing at runtime, compile a variant whose first predicate is `{ "op": "eq", "key": "severity", "value": null }` and retain the base union. Explicit null selects `write-high`, absence still holds, and integer 0 selects `end-low`. A variant replacing `end-low` with `end: "completed"` must fail compilation because the required export cannot reference `writeReport` on that path. A re-entry variant replaces `end-low` with an edge back to `assess`. With `{ "text": "first", "severity": 1 }`, the attempted second entry holds at the visit limit. With `assess.maxVisits: 2` and `plan.maxVisits: 3`, the second visit can produce `{ "text": "ok", "severity": 2 }` and enter `writeReport`. Its `text` binding must resolve to `"ok"` with the second visit and output digest.

### Registered operation, claim and receipts

A trusted native check continues to use its registered project snapshot and the current check runner. General process work uses the following registered-operation contract. A semantic adapter is required when direct execution cannot enforce the operation grant/fence or produce verifiable target postconditions. A reviewed service CLI can use the same argv path if it meets those requirements. Literal program and argv bound shell interpretation. They do not establish read-only behavior. Derive the required grant and confirmation from a reviewed intent resolver on typed inputs and the resolved target, and enforce its resource boundary in the host executor or owning service. If enforcement is unavailable, refuse admission.

Example manifest for the `writeReport` stage. The fixture's pinned preparation program exchanges exactly one UTF-8 JSON object via stdin/stdout. Its only job is to echo typed input for the owning adapter. The program gets no target filesystem path or credentials. The registered `publishFixtureReport@1` adapter enforces the write claim, commits the report and verifies readback. Declare both source artifact and interpreter pins. Test the fixture artifact with the executable whose SHA-256 matches the example. Other hosts require their own reviewed operation revision or supported equivalent manifest.

```js
import { readFileSync } from 'node:fs'
const input = JSON.parse(readFileSync(0, 'utf8'))
process.stdout.write(JSON.stringify({ reportId: input.reportId, text: input.text }))
```

```json
{
  "body": {
    "id": "fixture.write-report",
    "revision": 1,
    "executor": {
      "kind": "argv",
      "platform": "darwin-arm64",
      "interpreter": {
        "installationId": "fixture-node-24.22.3",
        "sha256": "ba7073582822078d8c90bca3facacc46690bc5366fab4b815aeef9148cd6e854"
      },
      "artifact": {
        "path": "prepare-report.mjs",
        "sha256": "08961e7508ac39bb32f60932d2353317bf039f7cbc8aa6d3bda38db6655e55b9"
      },
      "argv": [{ "installedArtifact": "prepare-report.mjs" }],
      "cwd": "isolatedRunner",
      "allowedEnv": {},
      "credentialRefs": [],
      "successExitCodes": [0],
      "timeoutMs": 3000,
      "maxOutputBytes": 1024
    },
    "input": {
      "channel": "stdin-json",
      "schema": {
        "type": "object",
        "properties": {
          "reportId": { "enum": ["r1", "r2"] },
          "text": { "type": "string", "minLength": 1, "maxLength": 128 }
        },
        "required": ["reportId", "text"],
        "additionalProperties": false
      }
    },
    "result": {
      "channel": "stdout-json",
      "schema": {
        "type": "object",
        "properties": {
          "reportId": { "enum": ["r1", "r2"] },
          "text": { "type": "string", "minLength": 1, "maxLength": 128 }
        },
        "required": ["reportId", "text"],
        "additionalProperties": false
      }
    },
    "intent": {
      "kind": "write",
      "namespace": "fixture.report",
      "instanceKeyFromInput": "reportId",
      "adapter": "publishFixtureReport@1",
      "grant": "fixture.report.write"
    },
    "requiredPostconditions": ["outputMatchesInput", "ownedReportReadback"],
    "export": { "reportId": { "from": "verifiedResult", "key": "reportId" } },
    "replay": { "requiresTargetIdempotency": true },
    "cleanup": {
      "kind": "separateOwnedEffect",
      "adapter": "publishFixtureReport.cleanup@1",
      "grant": "fixture.report.cleanup"
    }
  },
  "digest": "721589c38d0b6d056fde11017b3327df34235601a9c758a6c575f7764562fbc9"
}
```

The artifact digest hashes the exact fenced JavaScript body above, UTF-8 with one terminating LF. Check the immutable manifest, runner version, platform, interpreter and artifact content, grants, credential refs and target capability at admission. Resolve approved environment keys and credential references per operation and target, with no implicit host environment inheritance. Immediately before spawn, resolve/verifiably hold the exact host-installed files, recheck digests and runner identity, and run those verified bytes. Guard against file replacement between verifying and spawning. A typed binding can occupy exactly one allowlisted argument position if a manifest defines one. Validate type, syntax and option/path handling before execution. Never let result data select code, a shell expression or undeclared environment/credentials.

The resolver derives a `TargetPin` from the authorized workspace, operation and admitted `reportId`. The pin contains canonical `hostId`, `namespace` and the scoped logical `slot` (`workspaceInstanceId` and report key here), plus `expected` as either `{ "kind": "absent" }` or `{ "kind": "existing", "instanceId": "...", "incarnation": "..." }`. Resolve and canonicalize this on the execution host. GL-6 atomically claims the slot in its authority before effect. The same slot is the conflict domain for creation, mutation and cleanup, including when no instance exists. Record the expectation, run/visit/invocation, effect and monotonic fencing token. Verify the fence and pinned expectation at the owning mutation's commit. A different claimant cannot use the slot until policy permits transfer. If the backend cannot enforce fencing, hold the slot until it proves the first attempt cannot write. Borrowed instances remain borrowed.

For the fixture the approved adapter compares typed stdout with the exact stdin, and commits under the authorized fence and idempotency key. It then verifies the owned report instance and the expected content digest by readback. Process exit 0 and valid stdout JSON are intermediate facts. Stage acceptance policy may add owner gates or assertions. It cannot remove the manifest's mandatory assertions, runtime approval/confirmation, grant, identity, lease or capability checks. A declared read or `shell: false` cannot authorize writing. Record execution, effect and acceptance in separate receipts. The table records the minimum fields linking them:

| Receipt    | Durable fields and use                                                                                                                                                                                                                                                                                                                                             |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Execution  | Execution receipt ID, run/visit/invocation, operation revision and digest, effect ID and attempt ID, source/build/runtime/host pins, input/payload digest, claim token, verified program identity, start/exit/timeout/termination evidence, bounded output reference and digest. Proves what the runner observed.                                                  |
| Effect     | Effect ID, one stable idempotency key and request payload digest, intent, pre-effect target pin and any observed result instance/incarnation, claim and fencing token, attempt history, target receipt or reconciliation proof, and `not_applied`, `applied` or `unknown`. Store the intent and key before effect. Bind proven outcomes to the same target/effect. |
| Acceptance | Acceptance receipt ID, run/visit/invocation/candidate, execution and effect receipt IDs and digests, exact target instance and build, mandatory postcondition observations and deduplicated decision/result. Persist the authorized output digest only when all applicable gates and assertions hold.                                                              |

Before effect persist the canonical bytes of the request body (registered operation key and digest, intent, `TargetPin` and typed inputs), their SHA-256 payload digest, the effect ID and the stable idempotency key. Authenticate each attempted delivery and carry the current proof of claim separately from those immutable bytes. Reconciliation and authorized replay reuse those exact bytes and key, including the original expectation of absence. A new attempt ID does not alter the request. The owning backend checks the idempotency entry for the slot and key before applying current target preconditions to a first execution. Commit the effect and its idempotency observation atomically at the owning target, or require an equivalent authoritative reconciliation guarantee before advertising exact replay. Replay with the same digest returns the committed observation. It cannot create again. The same key with a different digest is an idempotency conflict. A fresh key needs its own authorized operation and matching expectation. A stale absence expectation against a created instance is `target_changed` once the original claim has resolved. During an incompatible live claim the request holds before effect.

Timeout, cancel and lost reply leave the effect unknown until an authoritative lookup proves applied or absent. Start with status or receipt lookup using the original request identity. Transport replay for an unknown effect requires current authority and target support for durable same-key deduplication. After cancellation only reconcile the original effect. A failed process can coexist with an applied or unknown effect. The created instance and incarnation are observations bound to the original effect receipt. Use them for verified readback and for a separately authorized cleanup effect with its own existing-instance target pin, claim, key and receipt. This never rebinds the creation request. Validate ownership and incarnation again before cleanup and hold for replacement, borrowed state or unknown cleanup.

**Creation replay golden** · Start with the scoped slot absent. Save the exact canonical bytes from `request` and key `create-r1`. The adapter's first commit creates `created-17` and records the key, digest and observed incarnation. Drop only its reply. Replay using the saved bytes and key even though a fresh target lookup now reports `created-17`. The fake backend returns the same receipt. After resolving the original claim, a new request with the same stale absence pin and key `create-r1-new` is refused before mutation. The fixture compares request byte equality and digest at replay. It also checks the observed incarnation for readback and proves only one effect.

```json
{
  "createReplay": {
    "request": {
      "operation": {
        "id": "fixture.write-report",
        "revision": 1,
        "digest": "721589c38d0b6d056fde11017b3327df34235601a9c758a6c575f7764562fbc9"
      },
      "intent": "write",
      "targetPin": {
        "hostId": "fixture-host",
        "namespace": "fixture.report",
        "slot": { "workspaceInstanceId": "fixture-workspace-1", "key": "r1" },
        "expected": { "kind": "absent" }
      },
      "inputs": { "reportId": "r1", "text": "ok" }
    },
    "key": "create-r1",
    "newKey": "create-r1-new",
    "expected": {
      "requestDigest": "bcb43579a4bc1c46bab5019c3b0814e511fc2e594767ad180154d52a6c57de1e",
      "replyLostState": "unknown",
      "replayState": "applied",
      "replayDigest": "bcb43579a4bc1c46bab5019c3b0814e511fc2e594767ad180154d52a6c57de1e",
      "observed": { "instanceId": "created-17", "incarnation": "1" },
      "writeCount": 1,
      "newKeyRefusal": "target_changed"
    }
  }
}
```

Record external observations, including clocks, randomness and source/build or target state, by durable reference and digest. Reuse requires a matching visit/invocation/build/target and accepted evidence identity plus the policy's freshness rule. A running old build retains its own evidence. Source bytes, build artifact, active target and observed postconditions identify claims about a new build.

## Prior art and scope

- [#11229](https://github.com/stablyai/orca/issues/11229) asks for deterministic native routing, structured inputs, a builder and triggers. Its comments distinguish the authoring loop in #15012 from YAML, visual and Automation needs. The execution-contract refinement adds explicit targets, prerequisites, readiness, assertions, receipts, conflict serialization, cleanup and reconnect behavior. The proposed graph makes these reviewable as data and retains orchestration v3 custody. [Execution-contract refinement](https://github.com/stablyai/orca/issues/11229#issuecomment-7070629538)
- [#11378](https://github.com/stablyai/orca/issues/11378) suggests issue-driven phases, iteration and human review. Use phases as observable stage/visit labels and keep model judgment within a work assignment. Approval maps to a native owner gate and iteration to explicit routes. A canvas edits the same definition that validation and execution consume.
- [#15012](https://github.com/stablyai/orca/issues/15012) proposes reusable model-authored JavaScript and headless workers. Its discussion distinguishes schema validation from acceptance and recommends stable step identities for recovery. The author closed it after v3 changed coordinator wakeup and consuming `check`. This records an objection to the proposed script loop. Maintainer review of native workflows remains open. [Closure comment](https://github.com/stablyai/orca/issues/15012#issuecomment-6537918683) · [Merged v3 PR](https://github.com/stablyai/orca/pull/36137)
- **Claude Code workflows** demonstrate prompt-to-plan authoring, plan approval, named phases, per-agent choices and saving a reusable workflow with inputs. Resume replays script control flow and can reuse agents from a matching call prefix. The example filters null fan-out results. Orca needs durable visit and effect keys, reconciliation against its Dispatches and explicit decisions about missing results. Persist time/random inputs, preserve each failed or missing slot and avoid replaying sibling work by position. Use existing configurable resource policies and workload budgets. [Claude Code workflows](https://code.claude.com/docs/en/workflows)
- **1DevTool Charts** demonstrates draft generation, canvas inspection and an explicit start action. Adopt that authoring separation and represent quality gates in the shared compiler. A canvas diagram or relationship among terminals provides insufficient evidence for execution, ownership and recovery. [1DevTool Charts](https://1devtool.com/features/the-builder)
- **Temporal and LangGraph** demonstrate deterministic replay over recorded events and checkpoints around fallible work. Temporal isolates effectful Activities and recommends idempotence. LangGraph checkpoints graph state and documents durable effect keys and the uncertainty of a missing acknowledgment. Preserve accepted inputs, effect attempts and partial evidence. Reconcile external effects through the owning API because a workflow checkpoint cannot attest to a remote installation. Existing Orca stores and the current coordinator can express these facts. A separate runtime or database would introduce another owner for scheduling and recovery. [Temporal workflow definition](https://docs.temporal.io/workflow-definition) · [Temporal Activities](https://docs.temporal.io/activities) · [LangGraph fault tolerance](https://docs.langchain.com/oss/python/langgraph/fault-tolerance)
- **Public contracts** should provide machine-readable request, result and capability schemas with explicit host/version negotiation. The proposed pipeline stream below addresses pipeline progress and recovery. A generic CLI agent-status stream and a full public SDK have broader scope. [#37016](https://github.com/stablyai/orca/issues/37016) · [#14273](https://github.com/stablyai/orca/issues/14273)

### Applicability and adapter criteria

Current pipeline admission is local Git only. Choose future capabilities on the host that performs and verifies the action. A paired mobile/web client may display or request an operation through its supported RPC grants while the actual work runs on a different, authorized host. A remote host advertises and executes its own tools and reports its own receipts. A local absolute path or browser profile name gives no remote identity. Folder workspaces need explicit input and artifact fingerprints and a path/instance model independent of Git HEAD. Git readiness is available only when its prerequisites can be verified. Native Windows, Linux, macOS, SSH and WSL need explicit launcher/path capabilities and actual runner evidence. Use the current process wrappers and encoding rules. [Cross-platform support](agents-md-refs/cross-platform-support.md) · [Admission check](../src/main/runtime/pipelines/v2/pipeline-v2-admission.ts)

| Procedure                                 | Target and capability boundary                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Extension setup, reload and compatibility | Install/update can affect a host-shared extension ID, while enablement is profile-scoped. The current [extension CLI](../src/cli/browser/browser-extension.ts) can list/reload an installed extension. A fresh profile alone cannot isolate updates to the shared install. Verify active manifest/build, affected profiles and support per API/context. Quiet file output is insufficient for build-ready, HMR and content-script reinjection. A native adapter may be needed for install scope and authority, observable reload or safe teardown. An import/launch, dispatch success or browser capability flag can coexist with a failed compatibility assertion. [#46537](https://github.com/stablyai/orca/issues/46537) · [#46542](https://github.com/stablyai/orca/issues/46542) · [#46544](https://github.com/stablyai/orca/issues/46544) |
| Web application                           | Existing browser and project test runners can handle page/profile/host, URL readiness, build/HMR generation, selected viewport/emulation, DOM and assertions. Keep browser engine support and unsupported tests explicit. Responsive/mobile web exercise browser capabilities. Readiness, observed assertions and artifact evidence are each bound to the active build. [#46545](https://github.com/stablyai/orca/issues/46545)                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Native mobile application                 | Require the actual device/emulator/simulator, platform, OS, bundle/package and installed build. iOS Simulator needs a capable Mac host, and Android depends on its own SDK/device capabilities. Verify native accessibility versus WebView context, visible app version and actual install/reload outcome. Isolation/reset and cleanup depend on device ownership. Use an adapter when native target identity or install receipts cannot be proved through an authorized CLI. [#46546](https://github.com/stablyai/orca/issues/46546)                                                                                                                                                                                                                                                                                                           |
| Native desktop application                | Pin platform/host, executable build, process incarnation and window identity. A reload can keep a renderer instance or replace the app. Native accessibility, DOM/devtools, foreground/background interaction and verification differ across host and backend. Check owned process/window before actions and after restart, with explicit verification of effect in addition to input delivery. [#46547](https://github.com/stablyai/orca/issues/46547)                                                                                                                                                                                                                                                                                                                                                                                         |

## Event projection and reconnect

The current v2 journal transaction writes run state, request receipt and event sequence together. `pipelinesChanged` is an invalidation hint. Effect and resource facts may be written by different transactions or stores. GL-7 uses a durable, authorized pipeline projection and consumes no native Run mail. [Current journal transaction and event page](../src/main/runtime/pipelines/v2/pipeline-v2-journal.ts) · [Current event notification](../src/main/runtime/pipelines/v2/pipeline-v2-events.ts)

1. Scope sequence and cursor to `(hostId, workspaceInstanceId, runId, streamGeneration)`. Host identity is the canonical execution host recorded at admission. A runtime restart preserves generation and sequence. Projection replacement or incompatible stream schema changes generation. Status/snapshot and the event endpoint resolve the same authorized project/host/workspace-instance/run selector and field visibility. Authenticate at open and check scope on each page/replay, including paired clients. A cursor confers no access. Every authorized reader of this stream sees the same sanitized, contiguous sequence. Private source facts outside the projection receive no stream sequence. A permission or projection-visibility change requires a freshly authorized snapshot. Neither API exposes raw mail or provider journals.
2. Assign monotonic sequence in the projection transaction. Use the scope tuple plus sequence as a stable event ID on every transport, independent of delivery and reconnect. Store one unique source fact key per durable effect/resource observation, with origin journal, fact ID, run binding and digest. When a separate store commits first, read its committed facts via a durable outbox or scan from a durable checkpoint and append/link idempotently. Write the append, link, fact-derived projection state and projector checkpoint in one projection transaction. A crash after the source write replays the pending projection. A crash after append deduplicates by source fact key. A later-linked fact receives its own projection sequence and keeps its source identity and any causal pins. Cross-store physical commit time does not define stream order.
3. Return a snapshot and watermark from one consistent projection read transaction. The snapshot contains every visible fact projected through that watermark. Reads of source journals outside that transaction cannot enrich the snapshot. On attach verify scope and cursor, attach the runtime wake listener and write a typed `subscribed` frame containing the accepted scope, accepted cursor and durable watermark at subscribe. The watermark is informational until the client applies facts. Replay strictly after the snapshot watermark or a later cursor the client already applied. Replay durable pages in order. Live notices prompt the same cursor read and may arrive twice or be missed. Attach-and-read/tail must catch events committed between the snapshot and the live listener, for example by opening the listener and re-reading from the cursor. If multiple commits occur while disconnected, emit each retained event under its stable ID.
4. Drive catch-up from the durable projection append wake and a journal reconciliation tick at least once per second on each open stream, independent of live notices. Use the tick to read after the delivered cursor even when no further commits occur. A healthy idle stream reads and queues a committed event within two seconds, covering one tick interval plus a one-second read/enqueue deadline. Emit a tail heartbeat only after a successful check when otherwise idle. If the read or enqueue misses its deadline, send typed `events_lost` with reason `tail_deadline` and the last safe delivered cursor for diagnosis. The client resumes from its last applied cursor, with reset only when retention/generation prevents replay. When the server cannot emit the failure frame, close the transport. A client with no event or heartbeat for three seconds reports a transport disconnect and resumes from its last applied cursor. This also bounds silence if the host stalls. Apply the same deadlines to successful progress or loss for backpressured streams.
5. Delivery is at least once. The client sends a separate typed `ack` containing scope and `appliedCursor`. This cursor is its greatest contiguously applied sequence for that scope, after dedupe and local state persistence. CLI can persist it locally. Optional transport ACK is cumulative/idempotent and can drive flow control. It creates no mailbox acknowledgment and grants no authority to delete history. A server going away before ACK returns may produce duplicates on reconnect. Retention follows the journal policy independently of subscriber ACK. A `subscribed` frame and a terminal event cannot ACK a cursor by themselves.
6. An expired cursor, a lost buffer where durable catch-up fails, or incompatible generation sends typed `events_lost` with replay or reset instructions and ends that stream. When replay is unavailable, fetch a fresh authorized snapshot/watermark, discard the old projection and resume after that watermark. Reject a cursor from an unrelated scope or beyond its high-water mark. Represent ordinary disconnects as transport status so a caller can reconnect with its last applied cursor. Report expired/denied authorization separately and require reauthorization. Run terminal state is a durable projected fact, available in snapshot or replay. It does not assert transport completion, process exit or cleanup completion. A client may stop following on its selected terminal fact or keep following later cleanup/reconciliation.

CLI, IPC and remote stream handlers expose the same projection, scope and versioned event cursor through their established transports. A client without streaming support can page authorized durable events. Native orchestration `check`, wait, inbox and ACK semantics stay in the native API.

**Lost final notice golden** · Advance a fixture monotonic clock. Connect from a snapshot with watermark 10 and complete the initial catch-up at cursor 10. Commit terminal sequence 11 at +100 ms and drop its only live notice. Keep the connection open and commit nothing else. In the healthy fixture the +1000 ms journal read delivers sequence 11. The client applies the fact once and ACKs cursor 11. The subscribed and ACK frames carry the shared fixture scope. As a recovery variant, make the journal read fail its deadline. The server emits a typed `events_lost` or the transport reports disconnect under the watchdog. Reopen at the last applied cursor if retained, or use the reset snapshot if expired. Either path reveals the terminal fact, with no change to native mail.

```json
{
  "lostFinalNotice": {
    "scope": {
      "hostId": "fixture-host",
      "workspaceInstanceId": "fixture-workspace-1",
      "runId": "run-report",
      "streamGeneration": 1
    },
    "snapshotWatermark": 10,
    "commit": {
      "atMs": 100,
      "sequence": 11,
      "kind": "run_terminal",
      "state": "completed",
      "dropNotice": true
    },
    "furtherCommits": [],
    "expected": {
      "subscribed": { "type": "subscribed", "acceptedCursor": 10, "watermark": 10 },
      "appliedSequences": [11],
      "appliedByMs": 2000,
      "ack": { "type": "ack", "appliedCursor": 11 },
      "deadlineVariant": {
        "loss": { "type": "events_lost", "reason": "tail_deadline", "deliveredCursor": 10 },
        "resumeAfter": 10,
        "appliedSequences": [11]
      }
    }
  }
}
```

## Ownership and integration points

The series coordinator owns the integration baseline and coordinates changes to shared contracts, migrations, RPC registration, catalog versions and event semantics. The separate native ownership fix needs orchestration and pipeline maintainers to review the same source and fixtures. Keep independent tasks on their own paths until they agree on these integration points. All feature owners deliver CLI/API contract, schema/fixture and reference changes with their feature. External assistant catalog and companion owners update their versioned projections from the same public contract. Native grants, discovery, effect and confirmation enforcement remain with their existing owners.

| Task  | Owns                                                                                                        | Review before overlapping changes                                                                                                                                                                                                                                                                                        |
| ----- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| GL-3  | Parameterized template authoring, shared draft validation and preview, publish/enable owner boundary        | With GL-4 settle definition envelope/version and model/script variants. Reserve a shared contract change in `src/shared/pipelines/v2/` or its approved successor. Existing validators/compiler and template RPC are shared. Draft and publication must retain distinct receipts.                                         |
| GL-4  | Script and justified operation execution, capability descriptors, typed results and effect/attempt receipts | Agree stage/binding/result schema with GL-3/5, journal/effect lifecycle with GL-6, public projection with GL-7. Extend the existing process/runtime ports, RPC/CLI and catalog schema together. Native agent settlement stays in orchestration.                                                                          |
| GL-5  | Typed condition validation, evaluation and branch evidence                                                  | Depends on GL-4 result semantics and GL-2 acceptance. Own the expression subset, missing rules and compiler integration. Review routing/event projections with GL-7 and editor projection with GL-11.                                                                                                                    |
| GL-6  | Canonical resources/targets, conflicts, ownership and cleanup                                               | Coordinate enforcement with GL-4's effect boundary and GL-7's facts. Own the resource journal/migration proposal and conflict/cleanup receipts if persistent storage is required. Protect borrowed resource identity, cancellation races and stale leases.                                                               |
| GL-7  | Durable pipeline event projection, cursor, auth and subscriber recovery                                     | Work from committed pipeline revisions and effect facts. Agree event IDs and retention with journal/resource owners. Add public streaming through existing transport and registration with catalog/companion owners. Absence of a live event triggers journal reconciliation. Native mail remains in its native custody. |
| GL-8  | Existing Automations admission and trigger mapping                                                          | Consume the public pipeline event/admission contract. Use a trigger delivery/request key and recheck project authorization. Keep supported triggers in [the Automation service](../src/main/automations/runtime-automation-service.ts), with explicit replay and no general save/build trigger promise.                  |
| GL-9  | `foreach`, parallel/join and worktree isolation policy                                                      | Requires GL-6 leases/cleanup and GL-7 causal events. Define stable fan-out keys, join on accepted facts, handle missing/failed branches, and preserve unrelated completed evidence. Reuse native supervision for model work. Keep configurable workload budgets separate from protocol limits.                           |
| GL-10 | Procedure fixtures and build/target-bound recipe evidence                                                   | Use GL-4/6/7 operations, resources and events. Prove each supported backend against a real target capability and fixture. Assert failed build, missing device, unknown install and borrowed-target cleanup behaviors.                                                                                                    |
| GL-11 | Visual editor over the published authoring schema                                                           | Use GL-3/4/5/9 contracts while preserving stable IDs and unknown-version refusals. Keep preview, validation, effect summary and approval in the common paths.                                                                                                                                                            |

The coordinator agrees shared signatures, fixtures, compatibility pins and migration/RPC/CLI/catalog reservations with the owners before independent module work starts. Keep schema/binding/effect/cursor types in the shared pipeline contracts or their approved versioned sibling. Independent modules and their focused fixtures can proceed in parallel against those signatures. The shared raw decoder/compiler and the compatible admission/execution and append/watermark hooks must be in place before connecting the callers that use them. The coordinator integrates those hooks and common registrations once and coordinates the versioned golden fixtures across modules. [Shared pipeline contracts](../src/shared/pipelines/v2/) · [Pipeline journal](../src/main/runtime/pipelines/v2/pipeline-v2-journal.ts) · [Effect journal](../src/main/runtime/pipelines/pipeline-effect-journal.ts) · [RPC contracts](../src/shared/rpc-contract/pipeline-v2-params.ts) · [RPC methods](../src/main/runtime/rpc/methods/pipelines/) · [CLI dispatch](../src/cli/pipelines/pipeline-v2.ts)

| Parallel owners                           | Agreement before dispatch                                                                                                                                                                                                                                                                                                                         |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GL-3 draft/editor × GL-4 execution        | Shared draft and compiled envelope, operation capability and typed inputs/results. GL-3 owns draft, template editor and preview fixtures, plus dedicated template RPC. Preview compiles without effects. GL-4 owns operation/receipt schemas and executor ports, registered operations and command fixtures, plus operation API/CLI declarations. |
| GL-3 draft/editor × GL-6 resource custody | Agree authorable target selectors and typed unsupported/preview outcomes. GL-3 displays a resolved preview or capability error. GL-6 owns target resolution, claims, persisted resource state and cleanup. Preview never acquires a claim.                                                                                                        |
| GL-3 draft/editor × GL-7 events           | Agree shared Run view fields and the draft versus published revision boundary. GL-7 owns the authorized read projection, subscriber event schema, distinct event RPC/CLI handlers and subscriber fixtures.                                                                                                                                        |
| GL-4 execution × GL-6 resource custody    | Agree `acquire/verify/release` port, slot/instance semantics, attempt/key link, fence and cancellation order. GL-4 writes typed effect receipts and owns its effect-journal component proposal. GL-6 owns the resource migration and claim/cleanup fixtures.                                                                                      |
| GL-4 execution × GL-7 events              | Agree durable fact IDs, effect/attempt and receipt projection, redaction and append link. The effect store remains the authority. GL-7 owns event projection and dedupe/reconnect fixtures.                                                                                                                                                       |
| GL-6 resource custody × GL-7 events       | Agree resource fact IDs, ownership/cleanup state projection and retention. Order via the pipeline append/watermark seam, even if resource/effect writes have a different source transaction. Reserve journal migrations together.                                                                                                                 |

The native guard worker owns the separate mailbox, native settlement and observer-only access change and its compatibility fixtures. The coordinator owns the check-recovery correction after both sides agree receipt kinds and the pump/reconcile callsites. GL-5 owns the evaluator and route decision fixture after its inputs are agreed with GL-4. Review and CI on the exact assembled source remain independent from the doc change and each branch's checks.

### Maintainer decisions

- Agree the durable native owner representation, read-only diagnostics, backfill compatibility and settlement protocol enforcement. Review the terminal verdict table and verify opposite-verdict, stale-attempt and stop interleavings. Review the typed check receipt contract and combined recovery callsites. The strict mailbox/settlement acceptance criterion remains open until the separate guard is reviewed and demonstrated.
- Approve schema version allocation, raw text transport and canonical digest rules, schema/expression subset, negotiation surface and extension compatibility. Decide whether a published v3 version can share the v2 API envelope or needs a negotiated API major. Retain a single runtime decision path and preserve v2 immutable digests.
- Agree what counts as a recoverable effect receipt, how resource ownership is reconciled across host downtime, and what authoritative postconditions an adapter must prove. Decide per domain where a reviewed configured CLI is sufficient and where the existing semantic API is necessary. Use fixtures to justify any new adapter.
- Agree event retention, cursor scope, privacy, source-of-truth ordering and mixed-version behavior. Define who can see response and operation evidence while keeping mailbox and provider/raw journals behind existing access controls. Keep the proposed generic workflow scope separate from this baseline's v2 qualification and upstream review.

## Validation and remaining evidence

**Executed at the source above** · macOS arm64, Node `24.22.3`, pnpm `12.18.0`, Vitest `5.1.0`, `ORCA_BACKGROUND_LAUNCH=1`. The fixtures use in-memory or temporary SQLite, test host ports and the actual pipeline/native code. No desktop process, external provider or service, active Run or profile was used. The scoped test command ran in foreground and passed all 8 tests in 4 files:

```sh
ORCA_BACKGROUND_LAUNCH=1 timeout 900 pnpm test \
  src/main/runtime/pipelines/v2/pipeline-v2-native-worker.test.ts \
  src/main/runtime/pipelines/v2/pipeline-v2-check-recovery.test.ts \
  src/main/runtime/pipelines/v2/pipeline-v2-migration.test.ts \
  src/main/runtime/rpc/methods/pipelines/pipeline-v2-recovery-methods.test.ts \
  --maxWorkers=2
```

These cover terminal binding before handover and discussion reuse, checks restart with/without durable process evidence, additive journal upgrades and old bytes, and explicit reconciliation/retry including the pinned Chat candidate after source-read interruption. The Chat recovery test uses a response port fixture. A full Chat provider turn and its automatic wakeup remain integration scenarios.

**Executed counterexamples** · An ephemeral `pipeline-v2-gl2-isolation.test.ts` passed 2 tests using the existing [`createOrchestrationRpcHarness`](../src/main/runtime/rpc/methods/orchestration/rpc-test-harness.ts), real SQLite and RPC handlers. The test file was removed from this documentation change. Reproduce with independent in-memory harness instances and `ORCA_BACKGROUND_LAUNCH=1 timeout 900 pnpm test <fixture-path> --maxWorkers=2`:

1. Use `setup(false)`. Create the unbound native Run row as the adapters do. Insert one fixture status message at `run:<id>`. `orchestration.check` as `term_coord` with the explicit Run returns `consumer_fenced` and leaves one unread message. Run `orchestration.runUse` for that terminal and Run, then repeat the same check. The generation increased by one and the same message ID became read. This exercises the role mailbox's ordinary take; it does not require repeatedly running a watch.
2. Use `setup(false)`. Create a Run with null binding, `createStartingWorkerDispatch` at the system root, prepare authority for a fixture Orca session address, and `markWorkerDispatchReady`. Call `orchestration.send` as that attested session with exact Task and Dispatch, `worker_done`, `succeeded` and body `Earlier report`. The test injects the already-resolved session caller at the RPC handler boundary. Native settlement returns `completed` and preserves that report on the Task. Call `pipelineV2ResponsePorts.completeResponse` with the same Dispatch/session and a submitted candidate with summary `Different Chat response`. The call resolves and the Task result stays the earlier report. The test invokes the observer's settlement port directly, without creating a provider turn. This confirms the duplicate behavior and reachable handler path for an attested caller. It does not claim a model on a particular launcher has that tool exposed.

**Follow-up verification** · Independent review `msg_7213027c6481` covered `ee6e628a2dea52caa5d8035dc583f9ca748cf31a`. In the follow-up the check-recovery finding was confirmed by reading the callsites. Documentation self-checks resolved file links and Markdown anchors, parsed the JSON, recomputed golden digests and checked the published example's expected routes with a small reference evaluator. The pinned Node executable ran the exact fixture program with a temporary directory, typed stdin and empty environment, yielding the expected typed stdout. Those checks cover the document and the preparation process. Target mutation, actual compiler/runtime behavior and the guards require separate execution evidence.

**Second review and document checks** · `msg_edfe5bed62ac` (Dispatch `ctx_fd84da9aa6f5`) reviewed exact ADR `12b12fd2af931ff4f213ec69ac3057e70bd0240e`, tree `b8434096c5463b4599c6912c87b25a2aeebb0457`. The remaining findings map to the draft/preview golden with admission-time model pins, the raw ingress golden, the creation replay golden, and the lost-final-notice golden. The failure-routing golden specifies the claim-denial hold before a repair branch. Verify by extracting those JSON blocks and following their preparation steps. Compare expected and computed digests over canonical bytes, and compare the exact refusal, route, write-count and applied-cursor outputs. These are document/reference-model checks. Runtime guard and check-recovery execution evidence remains separate.

**Acceptance scenarios for separate review** · Run on an isolated fixture host/profile with known input revisions and no production credentials. Record source commit, runtime build/platform, native and pipeline IDs, receipts and observed state. Drive UI validation, if needed, using background/hidden CDP and fixed viewport/state per repository policy.

| Scenario                               | Pass evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| System Run mailbox ownership           | Repeat counterexample 1 before and after restart. Refuse unrelated bind, take, ACK, push/replayed delivery and coordinator mutation with unchanged generation, unread rows and receipts. Exercise explicit selector and compatibility paths. Ordinary Chat, terminal, paired and historical coordinator wake/delivery/replay and separately authorized worker Dispatch mail still work. Authorized diagnostic reads preserve unread state.                                                                                                                                                                                                                                                                            |
| Chat response and competing settlement | Start task-only Chat with a fake provider through isolated background runtime and wait for the real status wake. Verify exact prepared protocol, accepted send/root turn, response item, candidate and native settlement identity. Race public submit, generic and relayed `worker_done`, native stop and stale attempts with the sole observer. Replay the exact same observation after native commit but before pipeline commit, and refuse an equal verdict with different evidence. Cut after preparation, binding, native delivery and candidate write. Lost launch acknowledgment still identifies observer-only Chat and never enables manual submit. Include late input, malformed result and cancelled turn. |
| Terminal and pre-pin Chat              | Submit through the attested path and report `worker_done` under the verdict matrix. Include wrong bindings, missing candidates, failed verdicts, stop, circuit break, lost receipt, a historical pre-pin record and kept-open reuse after restart. Preserve candidate/Task truth and verify which visits can advance.                                                                                                                                                                                                                                                                                                                                                                                                 |
| V1 and immutable legacy compatibility  | Exercise historic submit/route and gating before the next effect on normal and interrupted terminal Runs. Reopen fixtures and compare original definitions/data bytes and digests, including v2 omitted true/true semantics.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Native checks and unknown effect       | Stop the fixture runtime just after recording unknown category and before the hold write. In both restart and explicit reconcile verify a typed check read, retained active hold and zero new spawns or retries. Also exercise a missing receipt, malformed/wrong kind, a legacy ambiguous row, termination proof with and without a matching candidate, and no-start proof. Assert the agent launch decoder is never used for checks.                                                                                                                                                                                                                                                                                |
| Schema, execution and resources        | Run the authoring golden vectors, unconditional example and GL-5 fixture against the assembled implementation. Force unsupported revisions on admission and resume, route bypass, missing and repeat limits. On a local fake backend test shell argv boundaries, failed postcondition after exit 0, a lost install/publish response or unknown timeout/cancel, two conflicting claims/fences and borrowed/replaced instance cleanup. Confirm at most one effect for a supported exact replay and no stale build pass.                                                                                                                                                                                                 |
| Subscriber recovery                    | Commit at least two events across snapshot/tail, including a linked effect/resource fact from a different transaction. Reconnect after partial apply, redeliver one event, check monotonic IDs, dedupe and replay strictly after the applied watermark. Expire the cursor, change caller authorization, and distinguish loss/reset, disconnect and Run terminal independently. Native mail state remains identical before and after.                                                                                                                                                                                                                                                                                  |

Independent review of the updated ADR and exact assembled source, the separate native guard and check-recovery fix, and CI and integration remain acceptance gates for GL-2 and dependent dispatch.
