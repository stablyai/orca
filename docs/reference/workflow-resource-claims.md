# Workflow resource claims

Pipeline v3 resolves a selector on the execution host against the authorized workspace and registered operation. The resulting `TargetPin` carries `hostId`, `namespace`, a typed logical `slot`, and an `expected` state of absence or an exact `{kind, instanceId, incarnation}`. Creating, observing and cleaning up a resource use the same slot when they address the same resource. The expectation affects verification and never changes the conflict key.

| Selector namespace                           | Slot                                                                           | Available behavior                                                                                                                                                                                                              |
| -------------------------------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `workspace`                                  | Workspace ID, pinned to its Orca instance and directory identity               | Local Git and folder workspace observation. Existing resources are borrowed.                                                                                                                                                    |
| `git.index`                                  | Actual Git index path resolved in the pinned checkout, represented by a digest | Local Git observation. Linked worktrees have separate indexes. Re-observe before use and refuse changed identity. Existing indexes are borrowed.                                                                                |
| `fixture.report`                             | Workspace instance and logical report key                                      | Local SQLite fixture with fenced creation, durable readback and owned cleanup.                                                                                                                                                  |
| `browser.extension.installation`             | Host and extension ID                                                          | Typed refusal. An installation is host-shared across profiles, including profiles created for a run.                                                                                                                            |
| `browser.extension.enablement`               | Host, profile and extension ID                                                 | Typed refusal. An adapter that can also change the installed extension requires authority over the host installation slot.                                                                                                      |
| `desktop.window`, `mobile.device`, `process` | Host and logical window, platform/device or PID                                | Typed refusal. An adapter needs authoritative window/application incarnation, device and installed build, or process-creation identity. A recycled window handle, serial or PID alone carries no mutation or cleanup authority. |

Preview reads target identity and returns borrowed or unoccupied. The preview acquires no claim. Local Git and filesystem observation coordinates managed callers and may detect external changes. Those backends have no target-side fence for external mutation, so a write request requires a different reviewed adapter. Remote and WSL placement, browser, desktop and mobile backends require their own execution-host proof before advertising resource support.

## Acquisition, release and recovery

An attempt is bound to one target pin and its run, visit, invocation, effect and attempt IDs. Exact acquisition replay returns the same held claim. Two attempts on the same slot conflict before mutation. A different slot can progress while another remains held or unknown.

The SQLite worker allocates a monotonically increasing fence and keeps the exact claim in the resource component. The fixture checks the held claim and target in the transaction that creates the report and writes its receipt. The release transition accepts the exact claim with known evidence. For a fixture write, `applied` must name the backend receipt and its observed instance and incarnation. A `not_applied` release checks that no fixture write committed and invalidates the fence in the same transaction.

Disconnect, timeout or cancellation can leave an effect unknown. Mark it unknown with the exact claim and keep its slot reserved. There is no time-based release. On reconnect, inspect the original backend receipt by claim, stable key, payload digest and request. An unknown fence cannot perform a first write. A committed key returns the existing receipt for the same request even if the original absence expectation has since changed. A newly admitted request rechecks the current target and must supply its own authorized identity.

Cleanup is a separate authorized effect. Its request carries a new attempt, an existing-instance pin and the original creation claim. The fixture checks the run, slot, creation fence, current instance and incarnation in the same transaction as removal. It verifies absence before writing the cleanup receipt and settling the cleanup claim. Borrowed resources, replacements and still-held slots receive distinct refusals. The exact cleanup receipt can be looked up after disconnect. None of these operations removes files, processes, profiles, applications, extensions or worktrees.

Each resource transition and cleanup receipt appends an immutable fact. Facts contain the namespace, effect and attempt identity and outcome. The writer excludes target paths, fixture text and fence tokens from public fact payloads. A sibling's committed facts remain available while another slot is blocked. The resource journal remains the source of truth for resource facts and cleanup.

## Integration interfaces

- **Storage.** The SQLite worker initializes `PipelineStore.resourcesV3` in the existing schema transaction as component `pipeline-resources-v3@1`. Register its `journal` and `reports` groups with `PIPELINE_RESOURCE_JOURNAL_OPS` and `PIPELINE_FIXTURE_REPORT_OPS`, then adapt both groups to `PipelineResourceStorePort`.
- **Authoring and admission.** Use `PipelineTargetSelector` in authorable declarations. Inject `pipelineResourceWorkspaceLookup(runtime)` and the store worker port into `PipelineResourceService`. Call `preview(workspace, selector, access, key)`; supply the admitted report key for `fixture.report`. Pin the result from the authorized execution host.
- **Execution.** Inject `resources.forRun(runId, workspace, access)` as the `ResourceClaimPort` and persist the returned claim in the operation's intent before effect. A registered fixture operation commits through `reports.write(claim, {key, requestDigest, text})` and checks the result. Use `reports.receipt` for read-only reconciliation, and `reports.cleanup` or `reports.cleanupReceipt` for the separate authorized cleanup effect. Fixture claims use the write access port. Neither a claimed slot nor preview supplies operation grants.
- **Projection.** Scan `journal.facts(runId, after, limit)` and project its `{origin: 'resources', factId, runId, digest, payload}` using the pipeline event append/checkpoint. `sequence` is a source checkpoint. The public stream assigns its own sequence under its authorized run scope.
- **Transport.** Register `pipelineV3ResourceMethods(decodeCanonicalJson, resolveService)` with the common v3 envelope decoder and host-admin permission. Register `pipelineV3ResourceHandlers(readCanonicalInput)` with the CLI dispatcher and the common bounded UTF-8 reader that preserves the original text. Advertise preview and fenced fixture writes through v3 discovery only after assembly. Keep v2 behavior and capability declarations unchanged.

After registration, run the preview by passing a JSON input file with `projectId`, `workspaceId`, `expectedInstanceId`, `access`, and the typed `selector`. For example, read a Git index with `"access": "observe"` and `"selector": {"namespace": "git.index", "selector": "runWorkspace"}`.

```sh
orca pipeline resource preview --api-version 3 --input-file target.json --json
```

## Scoped verification

Run the resource scenarios against disposable SQLite and Git resources.

```sh
ORCA_BACKGROUND_LAUNCH=1 timeout 900 pnpm test src/main/runtime/pipelines/v3/pipeline-resource-claims.test.ts src/main/runtime/pipelines/v3/pipeline-local-targets.test.ts --maxWorkers=2
```

The scenarios interleave claims through two SQLite connections, leave one slot unresolved while another commits, reopen storage, replay a lost reply, and check borrowed, replaced and stale-fence refusals. The Git scenario creates two linked checkout indexes and replaces a folder path to exercise actual incarnation checks. The scoped verification runs on macOS. Linux and Windows runtime qualification and the assembled CLI, operation and event transport checks are pending.
