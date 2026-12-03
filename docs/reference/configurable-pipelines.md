# Configurable task pipelines

Pipelines are an opt-in native workspace capability. Ordinary workspace creation does
not open a pipeline database. Initial pipeline admission supports local Git worktrees
only; remote, SSH, WSL and folder workspaces retain their ordinary creation paths.
See [parameterized workflows](parameterized-pipeline-workflows.md) for schema 3
authoring, [workflow resources](workflow-resource-claims.md) for target preview,
[workflow triggers](pipeline-workflow-triggers.md) for native v2 and v3 admission, and
[pipeline event streams](pipeline-event-stream.md) for scoped replay.
The native engine, editor, run history and versioned CLI/RPC share one definition and
the same executor and source checks. The optional `task-pipelines` plugin contributes
legacy profiles and a panel; it is not the v2 engine or editor. A private assistant
catalog adapter is an external consumer, never a runtime dependency.

## Use Pipelines in Orca

Open **Pipelines** from the sidebar and select a local Git project. Open **Create template** and choose **Empty canvas** or **Create with AI**. Both use the workflow editor and its stage palette. Use [Parallel and For each](pipeline-parallel.md) to group Agents and Commands and continue after the join. The [workflow guide](parameterized-pipeline-workflows.md) covers preview, owner publication and Run history. Select an ordinary managed workspace on the version's execution page to start the published workflow.

## Existing versioned task pipelines

The optional `task-pipelines` plugin pilot and the versioned v1/v2 CLI use the original native task pipeline definitions. The pilot's `pipeline.configure` contract accepts owner-supplied literal program, argument and timeout settings for its existing profiles. The v2 template methods remain available to versioned CLI callers. The workflow editor uses schema 3. Existing task pipeline runs and saved drafts retain their original data.

The [pipeline lifecycle design](../configurable-pipelines-lifecycle-design.md)
traces the current execution and recovery paths through native orchestration v3.
It records the ownership review and the proposed JSON contract for future stages.

Pipeline SQLite transactions and file preparation run in a dedicated worker through
the existing worker request queue. A lost worker reply leaves the write's outcome
unknown; callers inspect or replay its exact receipt instead of repeating work.
Invocation binding is persisted before task handover. Unmanaged driving input into
a session with pending owner evidence records an invalidation intent before bytes
are sent. If delivery then fails, the conservative session-sync hold remains until
the owner reconciles it; the intent does not claim successful delivery.

## Definitions and completion

Published definitions are immutable. Edit a draft or copy a published definition,
validate it, and publish a new version. Presets (`single`, `implement-checks`,
`configurable-review`, `coding`, `research`) are editable starting points. No fixed
role list, review stage, reviewer model, or stage sequence is mandatory.

`evidenceSchema: review` specifies a result shape. It does not require independence.
Each agent stage separately selects `executor.session: {kind: fresh}` or
`{kind: reuse, groupId: ...}`. `independent: true` keeps that stage's session apart
from implementation context; independent stages may share a separate review group.
Model, surface, effort and permission compatibility are checked before reuse.
Sharing implementation context is self-review and is never labeled independent.

`workflow_complete` confirms the selected route finished, without certifying source
readiness. `reviewed_source` also requires current trusted checks, a clean commit,
the selected review outcomes and no remaining critical/important review findings.
Each `reviewRequirements` entry can select independence and freshness explicitly:

```json
{
  "stageId": "review",
  "acceptedOutcomeIds": ["approved"],
  "independent": false,
  "freshSession": false
}
```

This permits source readiness after shared-session self-review under those selected
requirements. A requirement with `independent: true` demands a separate session;
`freshSession: true` demands a fresh session. **Absent fields retain the legacy
`true`/`true` semantics.** Parsing does not materialize defaults or rewrite a saved
definition, and the pinned legacy definition digests remain unchanged.

Review readiness checks actual source bytes, the exact accepted visit and invocation,
native Dispatch settlement and clean commit identity. Source changes remove readiness.
Review refuses Git indexes with assume-unchanged or skip-worktree flags because Git
status alone cannot establish that their worktree bytes match a clean commit. Orca
does not change those flags. Native checks use trusted literal program/argv, never
stage prose or shell interpolation.

## Results, interruptions and recovery

New Chat invocations receive task scope and a short result contract, without worker
bookkeeping. Only the normal root turn opened by the exact accepted send can supply
a result. Another input, an unknown end, cancellation or a provider failure cannot
be promoted to approval. Terminal and structured Dispatches with a durable native
report protocol marker retain attested submission.

New v1 and v2 pipeline Runs record their exact pipeline run ID with the native
owner when the native Run is created. A v2 Dispatch claim checks that ID before
binding its invocation to the owner. `orchestration run-use`
and consuming `orchestration check` cannot take their Run mailbox. Authorized
`orchestration inbox` history and the worker's own Dispatch mail remain available.
Global `orchestration reset` scopes (`all`, `tasks`, `messages`) refuse the whole
operation when the native database contains a pipeline owner or a v2 candidate pin.
The refusal precedes native and runtime reset effects, even in a mixed database.
Databases containing only unmarked records retain ordinary reset behavior.

New v2 Chat Dispatches reserve settlement for the pipeline observer before handover.
Before sending, Orca records the delivery session, exact operation ID and native
assignment binding. The observer can recover that request from the native pin if
the pipeline launch receipt is lost. It checks the accepted send, root turn,
response identity and the saved candidate digest. Conflicting pins and unproved
sends hold for reconciliation. Generic `worker_done` and `pipeline submit` lack
authority on this Dispatch. The pipeline journal saves the exact response
observation with its candidate or confirmed interruption before settlement. A
fresh settlement requires the same journal proof and rechecks the latest native
assignment and stop fence in the native write transaction. After a lost reply,
recovery can read the exact committed native report while the Chat host is
unavailable. The read checks report identity, assignment, verdict and normalized
task result without changing native state. Before adopting a successful result,
recovery and the pump also verify that the current source matches the saved
candidate and that the applicable review and evidence requirements still hold.
An editing stage may capture a new source revision when it saves the candidate.
Later source drift or an unreadable source holds the attempt with the original
candidate, observation and native report. An exact committed interruption can
still recover using the native receipt and lifecycle fences.
Chat status events wake the existing pipeline pump through the runtime status stream.

V2 terminal candidates use `pipeline submit` followed by attested `worker_done`.
Submit captures the active assignment in native storage, saves the candidate in
the pipeline journal, then pins its digest before acknowledging it. The native report
transaction records the pin it saw when the report settled. A successful report
with a matching pin permits the declared result or a valid blocked disposition.
A success with missing or conflicting proof holds for reconciliation, including
when the candidate arrived after the report. A failed report or confirmed stop
interrupts the visit and retains any candidate as evidence. Circuit break and
superseded assignments keep distinct holds. These dispositions preserve any
existing session-sync hold.

Control fields (`status`, `outcomeId`, typed `evidence`) stay separate from optional
`explanation`. Deterministic normalization moves only evidence annotations named
`verification`, `commit`, `notes` or `explanation` into explanation. It preserves their
JSON data, every finding and the declared outcome. Other schema errors remain holds;
there is no format-only agent rerun and no inferred approval. Structured provider
output is not requested without verified provider support.

`pipeline status --api-version 2` exposes `currentInvocation.responseObservation`:
the request/client message identities, root turn and final response row, bounded raw
text, its canonical fingerprint, truncation flag and precise validation issues.
The original blocks remain in the native journal under those identities. Quota,
cancellation, malformed result, transport uncertainty and source mismatch retain
separate categories; source mismatch can retain the provider category too.

`pipeline reconcile --api-version 2` inspects the existing invocation. It can recover
a normal pinned response after a source-read interruption, save the candidate, and
settle the exact Dispatch without another agent turn. For a fresh result
settlement, recovery rechecks current source, clean review commit and the same
accepted send, root, final item and raw response digest. It settles paused.
Owner gates remain gates. Pipeline and native Dispatch journals are separate,
recoverable writes, not one cross-database transaction. An uncertain native effect
remains held; `retry` cannot bypass it and creates a new visit only after definite
interruption or blocking is established.

V2 checks record group or tree termination separately from the check outcome.
On macOS and Linux the process host starts a check in its own process group and
requires the kernel to report that group gone. Root exit, including an exit by
signal, can leave the group alive. The proof covers members of that group. A
command that starts work outside the group falls outside that guarantee.
On Windows, the [job runner](windows-pipeline-check-process-proof.md) starts a v2
check in an owned job before execution and records `windows_job_empty` after
the root exits, the job is empty, and both output streams drain. A refused launch
records `not_started` when no check has run. A verified stop interrupts the check
sequence. An unconfirmed outcome remains held for reconciliation.

Restart and `reconcile` use the receipt for the exact invocation. They accept an
existing result only when the candidate, check evidence, outcome and current
source match. Proven termination without matching evidence interrupts the visit.
An unknown process outcome or an unusable receipt keeps the check held. `retry`
requires proof that the prior checks ended or that preflight refused them before
any process started, along with the normal retry rules and budgets.

Historical V2 receipts that recorded only `processComplete` or root termination
give no group or tree proof. An older visit can still display `interrupted`.
Retry keeps it held when the exact invocation or proof is missing. V1 retains its
existing receipt semantics.

## Findings and usage

Findings have stable IDs, retained across returns. A `findingUpdates` entry can report
`fixed`, `open` or `disputed` with a rationale; a dispute also cites its task
requirement. A fixed claim becomes `fixed_verified` only after current trusted checks
and a later accepted review. A dispute is acknowledged only by an explicit owner
gate accepting its candidate. Disappearance from a later response alone does not
remove a finding. `completionPolicy.findingPolicy: tracked` gates important retained
findings on those dispositions. `findingDisputes: owner_acknowledgment` (also the
absent-field default) requires that owner acceptance. The explicit `stage_rationale`
choice accepts requirement-citing disputes from accepted stages without owner gates;
owner acknowledgment remains separately reported. The configurable-review preset
selects this choice explicitly. An absent finding policy retains legacy latest-review
completion semantics. Status reports bounded summaries and explicit omissions;
complete evidence stays in the stage artifacts.

Visit usage reports journal-confirmed duration and available provider-reported root
turn tokens. Codex counters deduplicate repeated totals and use billable increments;
Claude result accounting replaces an earlier observation on replay. Uncached input,
cache read, cache write and output are separate; reasoning is a subset of output.
Helper usage may be unreported. Context-window estimates are not spend totals.
Missing measurements and USD without verified pricing remain unknown, never zero.

## Storage and compatibility

The pipeline journal component is version 3; engine, definition and public API stay
version 2. Opening a version 2 journal upgrades only the component marker and preserves
existing run/definition bytes. Unsupported component versions fail closed. New
optional accounting annotations are declared in wire and durable journal schemas.

Native orchestration schema 54 adds the pipeline run ID to the existing owner
relation. Older owner rows retain their fences and have no retroactive pipeline
run attribution. Earlier native records of a Chat settlement can support
read-only replay when their durable request binding still proves the assignment.
An active historical v2 terminal can pin a candidate through a fresh attested
submit or exact submit replay while its assignment remains eligible. A Chat
Dispatch requires positive native report authority for that path. Historical
task-only Chat can still use its exact accepted request and response journal.
When both the protocol marker and request evidence are missing, it remains held
even if the assignee can send a generic worker report. An earlier report without
durable proof that it saw the exact candidate leaves the invocation held. V1
retains its submission and native sequencing rules.

Validate upgrades and restart/recovery in a separate background development profile.
Keep the old profile and a consistent pre-upgrade backup for rollback; do not point
an older application at a profile that wrote newer pipeline receipts or annotations.
Do not replace production or reuse active/unknown requests to test an upgrade.

CLI discovery starts with `orca pipeline describe --api-version 2 --json`; template
save/show/validate expose the same schemas. Mutation receipts and runtime/workspace
pins remain required. Reviewed external catalog entries use this same API under
their existing grants and executor confirmation, without a second tool-integration
step.
