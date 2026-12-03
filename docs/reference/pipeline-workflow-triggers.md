# Workflow triggers

Workflow triggers admit one published pipeline on the execution host. Both API versions provision a fresh local Git worktree through Orca and skip workspace setup. Native pipeline execution uses the workflow's published owner gates. API version 2 continues to accept a published v2 definition, selected by `engineVersion: 2`, `projectId`, `id`, string `version`, and `digest`, with the closed input object `{"task":"…"}`.

API version 3 admits a published `native-workflow-command@1` release containing one Command with terminal routes. Before provisioning, the adapter resolves the exact published release and validates the typed inputs and Command bindings. Releases that require an Agent, registered operation, group or multi-stage plan return `unsupported_workflow`. A supported Command can use a typed predicate on its accepted result when routing to a terminal edge.

Provisioning uses the local project's current `HEAD` commit and skips setup and remote refresh. Admission rechecks the owner or Automation grant, exact workspace instance, source and released executable and script pins before creating the native Run. The same process and receipt code serves runs started from a workspace. This lane currently requires a local Git project on a macOS arm64 host.

## Manual and scheduled

The CLI uses host-admin permission on the existing authenticated transport. API version 2 uses `pipeline.v2.trigger.{run,bind}`, and API version 3 uses `pipeline.v3.trigger.{run,bind}`.

```sh
orca pipeline trigger run --api-version 2 --input-file run.json --json
orca pipeline trigger run --api-version 3 --input-file typed-run.json --json
orca pipeline trigger bind --api-version 3 --input-file typed-schedule.json --json
```

A manual request contains a caller-chosen `requestId`, an exact `definition` selection, and `inputs`. A schema-3 release uses a numeric version and takes `inputs` as `{"codec":"canonical-json@1","jsonText":"{\"count\":2,\"mode\":\"full\"}"}`. Use the exact `projectId`, `id`, `version`, and `digest` from the publication receipt, and set `definition.schemaVersion` to `3`. The raw input text preserves duplicate-key and number-token validation. Formatting and property order do not affect the request identity once the text is canonicalized.

`expectedRuntimeId` is optional and applies to the current connection. On reconnect, use the same request and the current runtime ID if supplying one. Successful admission gives `{"status":"admitted","runId":"v3-operation:…"}` for schema 3 and the existing `v2:…` ID for schema 2. A refused response has a typed `code`. `reconciliation_required` includes the reserved run ID. Reissue the same request to check for the committed run. The host looks up the exact native binding and applies the current trigger authority before returning a schema-3 receipt. Reconciliation never repeats an uncertain worktree create.

A schedule binds the same fields plus a `name` and `source` such as `{"kind":"schedule","rrule":"FREQ=DAILY;BYHOUR=12;BYMINUTE=0","dtstart":1795780800000,"timezone":"UTC"}`. Bind returns the Automation ID. Orca's existing timer, occurrence calculation, wake gate, grace period, owner, and due-run policy drive the binding. The Automation occurrence records `pipelineRunId`. Its completion means the workflow was admitted, and the workflow's own status and GL-7 stream report execution progress. Pause and remove bindings through Automations. A binding's definition and inputs are immutable. Use a new bind request to select a different definition. The manual trigger command supplies its own request ID and typed input; a generic Automation Run now refuses a workflow binding.

The current host must own the schedule and resolve the same registered local Git project. The adapter refuses folder-only projects, SSH or paired execution targets, WSL Git, one-shot waits, reuse, prechecks, and custom setup or base-branch settings on a workflow schedule. Ordinary Automations continue through their existing launch paths. Deploy a trigger-aware host before enabling workflow bindings.

## GitHub pull requests

The binding source is `{"kind":"github-pr","event":"pr_opened","botId":"…","installationId":"…","repositoryId":"…","repository":"owner/repo"}`. It creates a GitHub rule on an existing active bot using the connector's existing find, source delivery, deadline and schema checks. The host checks the saved account, bot, rule, installation, repository grant, numeric repository identity and local project's GitHub origin. The authenticated Connector Cloud poll is the ingress for that account.

The supported delivery is `kind: trigger` for the matching `github.pr_opened` rule with structured PR metadata. The connector's owner-event suppression applies. The adapter accepts an exact numeric PR ref or a legacy repository-and-number conversation backed by the same rule and structured repository ID. PR metadata supplies the trigger identity, including the delivered head SHA. The binding supplies the complete workflow inputs. Version 2 uses the ordinary local worktree base and version 3 pins local `HEAD`.

The connector's standalone `pr_event` handler currently accepts and drops those deliveries. The workflow adapter uses the matched Automation route. Unsupported kinds and missing structured PR metadata receive a typed refusal. The binding schema covers schedules and PR-opened events. The live producer and a linked installation are outside the disposable fixture's scope.

## Receipts and assembly

- The trigger journal atomically reserves a trigger identity, pins the request digest, and assigns the native creation and run IDs. Manual identity uses the project and request ID. A schedule uses its Automation ID and exact occurrence time. A PR uses the Automation ID, exact PR ref and source event key. The delivery ID is an independent, unique alias under that Automation, so redelivery with a new delivery ID can find the same event and reuse of one delivery for another event conflicts. The reservations live in the pipeline database independently of Automation history retention.
- A losing concurrent request or a request after restart can read the existing receipt or reconcile an exact committed run. The winning reservation is the only path to workspace creation. Owner-gate decisions continue through the admitted run's existing command and revision checks.
- Instantiate `PipelineTriggerJournal(db)` inside the existing `PipelineStore` schema transaction as `triggerAdmissions`. Add `triggers` to `PIPELINE_STORE_GROUPS` and dispatch it with `callPipelineStoreMethod(store.triggerAdmissions, PIPELINE_TRIGGER_STORE_OPS, request.op, request.args)`. Expose `triggerAdmissions: methods('triggers', PIPELINE_TRIGGER_STORE_OPS)` on the worker client using the existing `StoreMethods` mapping, with `PipelineTriggerJournalPort` as the host contract. The host port returns `unsupported_host` while this assembly capability is absent.
- The existing `PIPELINE_TRIGGER_RPC_METHODS` and CLI handler group register both trigger versions. Run `pnpm generate:rpc-params-catalog` after assembling changes to workflow RPC methods in the integration tree. The GL-8 catalog contribution is the two `pipeline.v3.trigger.*` entries and their schema imports. GL-7 observes the committed native run through the existing journal.
- Schema 3 adds the registered project identity to the trigger request fingerprint and uses the native workflow run ID derived from the trigger reservation. The native workflow binding pins the release, worktree instance, source, and digest of the complete canonical input. Existing schema-2 request fingerprints, persisted bindings and run IDs are preserved. The existing owner and run recovery paths apply to both versions.

## Disposable verification

```sh
ORCA_BACKGROUND_LAUNCH=1 timeout 900 pnpm test src/main/runtime/pipelines/pipeline-trigger-admission.test.ts src/main/runtime/pipelines/v3/workflow-trigger-command.test.ts --maxWorkers=2
```

The schema-2 fixture exercises the scheduler's due occurrence path and the connector's delivery parser and dispatch. It reopens the database to replay an occurrence, reattach a PR delivery after a lost receipt, and verify a same-event retry with a different delivery ID. The schema-3 fixture uses the trigger RPC methods, the existing scheduler occurrence and owner checks, native release publication and Command admission, real Git worktrees, and a disposable SQLite file. It checks typed refusals before provisioning, canonical replay after a lost settlement and reconnect, conflicting inputs, and one process receipt per admission. Live scheduling, linked connector delivery, mobile clients, and Windows/full CI are outside this proof.
