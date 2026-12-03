# Parallel pipeline stages

`workflow.parallel@1` adds `parallel` and `foreach` stages to the schema-3 workflow plan. The enclosing visit owns the fan-out, its join and its outgoing edges. Each branch references a compiled child stage and receives an object supplied by the enclosing stage's resolved inputs.

| Field                                      | Contract                                                                                                                                                                      |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `parallel.branches[]`                      | Each entry declares `key`, `stageId`, `inputKey` and `workspace`. `inputKey` names an object in the enclosing inputs.                                                         |
| `foreach.itemsInput` and `foreach.itemKey` | `itemsInput` names an array of objects in the enclosing inputs. The own property named by `itemKey` supplies each item's stable string key. Each child receives its own item. |
| `foreach.body`                             | Declares the child `stageId` and `workspace` for every item.                                                                                                                  |
| `workspace.kind`                           | `current` borrows the Run's pinned workspace. `isolated` requests a new managed worktree from the admitted Git commit.                                                        |
| `concurrency`                              | A positive safe integer configured for the visit. Reserved or unresolved attempts hold capacity until their outcomes are known.                                               |
| `join`                                     | Requires `acceptance: "all-complete"`, `onFailure: "fail"` or `"hold"`, and `empty: "accept"` or `"hold"`.                                                                    |

For example, a `foreach` over `reports` can use `reportId` as its item key and point at a child Command named `renderReport`.

```json
{
  "kind": "foreach",
  "itemsInput": "reports",
  "itemKey": "reportId",
  "body": { "stageId": "renderReport", "workspace": { "kind": "current" } },
  "concurrency": 3,
  "join": { "acceptance": "all-complete", "onFailure": "fail", "empty": "hold" }
}
```

Keys match `^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$` and must be unique within one visit. They are public identifiers. Branch order is ascending key order. The stable branch selector is `(runId, visitId, key)` in its admitted project, host and workspace instance. An attempt adds `invocationId`, `attemptId` and `pinDigest`. The pin covers the item input digest, the child's compiled stage digest, the named dependency digests and the workspace request with its source commit when available. The coordinator supplies causal dependency digests and the child executor validates its resolved input and accepted result. An editor should keep keys stable when reordering items or editing presentation.

## Join and recovery

| Branch state | Meaning                                                                                                                                |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| `missing`    | The current pin has no outcome. The coordinator may reserve it when capacity is available.                                             |
| `complete`   | The engine accepted the exact attempt against its current pin and persisted its output and evidence.                                   |
| `failed`     | The owning executor supplied definitive failure evidence for the attempt.                                                              |
| `blocked`    | An authority, target or execution precondition refused the attempt. A resource conflict has its own reason.                            |
| `unknown`    | An attempt was reserved and its final outcome is still unproved. Its earlier input and invocation remain available for reconciliation. |

Unknown attempts hold the join, including an unknown attempt whose key was removed from the current inputs. A selected blocked attempt also holds the join. Missing attempts keep it pending when there are no holds. With every selected branch definitive, any failure selects `failed` only under `onFailure: "fail"`. A successful join requires every selected branch to be complete or an explicit acceptance of an empty selection. The joined output contains a `branches` array of `{key, output}` in key order. `usage: null` means no counters were observed. Counters supplied by a child executor are kept on that attempt.

Reopening the journal recovers the same branch identities and receipts. Reordering items leaves their pins intact. Changing a pin invalidates that branch's current result and keeps its previous receipt available by exact attempt selector. An unresolved attempt keeps its original pin and capacity reservation when inputs change. The owner may record `preserve` with an exact decision ID and revision. This records the disposition while holding the original attempt and any outstanding resource claim. The existing effect or native worker authority can later supply proof for that attempt. Recovery reads its original receipts and never calls the launch path. A change to a different branch leaves completed, matching pins intact.

Join acceptance authorizes the enclosing stage's configured edge through the normal owner and routing gates. Source-control mutation, worker release and worktree cleanup each require their own authority. Current workspace bindings are borrowed. Managed Git placement creates an exact branch from the pinned commit in the Run's registered local repo and leaves setup and default tabs off. The host's existing create path reserves the worktree path and branch and verifies returned identity. Workspace creation hooks may refuse the request. A hook change to the pinned name, branch or base is rejected before creation. A lost creation reply remains unknown until the workspace owner proves its exact outcome. Separate Git checkouts have separate indexes and can still share host or repo resources. Commands in the current workspace run one at a time under its exact resource claim. Isolated branches can execute up to the declared concurrency. The native profile requires managed local Git worktrees.

## CLI and RPC

```sh
orca pipeline parallel snapshot --api-version 3 --input-file scope.json --json
orca pipeline parallel receipt --api-version 3 --input-file attempt.json --json
orca pipeline parallel preserve --api-version 3 --input-file disposition.json --json
```

The corresponding methods are `pipeline.v3.parallel.snapshot`, `.receipt` and `.preserve`. Each request uses the `canonical-json@1` envelope. Snapshot takes `{scope}` where scope includes `runId`, `stageId`, `visitId`, `projectId`, `hostId`, `workspaceId` and `workspaceInstanceId`. Receipt takes `{attempt}` with the exact attempt selector returned in a snapshot. Preserve takes `{attempt, disposition: {kind: "preserve", decisionId}, expectedRevision, expectedRunRevision}`. An optional `expectedRuntimeId` pins the running host process. Reads show the current outcomes or exact historical evidence, usage and workspace ownership. The receipt includes attempt identity, usage and workspace placement. For an Agent it also shows the native Dispatch, Chat session and bounded response observation when available.

## Native Command children

On a macOS arm64 host advertising `workflow.parallel: 1`, use `native-workflow-parallel-command@1` for a single entry group and its Command children. A child receives its input object from that group and declares empty `inputs` and `edges`. Define its executable and result in `commands[stageId]` using an inline definition or an exact published reference. The compiler requires a join schema with a `branches` array that can hold each child output. Bind the workflow's exports from the accepted group result. The group takes unconditional terminal edges and may require owner acceptance.

Admission pins the release, workspace instance, source commit and each branch's typed input and Command. Under the native invocation lock, the branch journal reserves each attempt and records its workload placement and exact workspace claim. The same Command executor issues the exit, effect and output receipts. The join verifies them before submitting its owner decision or completing the Run. A Command that cannot verify its source or process outcome holds the branch. Reopening reads the original attempt and receipt without reissuing the process.

Use v3 Run status for the join state, exact effect selectors and accepted outputs. Read each exit and effect through `pipeline.v3.operation.receipt` with that branch's workspace instance. An unresolved delivery remains held and can be retained with `pipeline parallel preserve`.

## Agent branches and continuation

The automatic compiler selects `native-workflow-grouped-composition@1` for an Agent branch or a group with ordinary stages before or after it. A group can mix Agent and Command children. A For each body uses the same Agent or Command with a separate typed object and attempt for each stable item key. Set `maxItems` on the For each array schema. An expanded group allows up to 32 items or branches and concurrency up to 32, within the graph's visit budget. A child belongs to one group and has empty `inputs` and `edges`. A group has one unconditional accepted transition. A failed transition, if supplied, ends the Run. The accepted group output always contains `branches` and can expose `status: "accepted"` when declared in the schema. Bind either field by the group stage ID in the same way as an ordinary stage output.

Select the agent and model from Orca's native Chat catalog. **Freeform response** records normal Chat text and the resulting source revision. Use an isolated worktree when an Agent will write artifacts. Its files stay in the exact workspace named on its attempt. In the current workspace, a source change pauses the group until the pinned source is restored. **Structured JSON** requires a JSON object that passes the child's released schema. Select owner review on an Agent branch to approve its exact response before joining. Owner review on the group is a separate decision before the next stage.

The branch journal pins the attempt and native Dispatch before prompt delivery. It verifies the pinned message and root turn against the native Chat journal and records the matching orchestration response receipt. On restart the runtime checks the same Dispatch and response receipt. If the host cannot establish delivery or completion, the same attempt remains held. Inspect the Dispatch and its Chat, or choose **Stop branch** to request a guarded stop. If the host cannot confirm the stop, retain the attempt and recover the original native session. **Retry branch** creates a new attempt only after a definitive failure with a receipt and a held join. Up to three attempts are allowed per key. A paused Run issues no new work. Resume the same Run to continue recovery.

The owner can invoke these actions through `pipeline.v3.parallel.preserve` with the same exact attempt, group and Run revision fields as preservation. Set the disposition kind to `accept`, `stop`, or `retry`. Each action carries its own decision ID. A verified stop produces failure evidence for the existing attempt, and the configured failure policy decides whether to fail or hold the group.

## Scoped verification

```sh
ORCA_BACKGROUND_LAUNCH=1 timeout 900 pnpm test src/main/runtime/pipelines/v3/workflow-parallel-runtime.test.ts src/main/runtime/pipelines/v3/pipeline-parallel.test.ts --maxWorkers=2
```

The native fixture publishes both group kinds and runs Command children in current and isolated managed Git worktrees. It drops one durable receipt reply, rejects a stale Run revision, reopens SQLite and uses the original receipt to finish the owner-gated join. It verifies that each process ran once and that the accepted outputs match the branch inputs.
