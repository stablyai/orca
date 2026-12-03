# Typed pipeline conditions

A schema-3 workflow can pin `typed-conditions@1` and `router.typedConditions: 1` under `pipeline-router@1`. The compiler validates the stable edge IDs across the whole definition, checks targets and rejects an edge after an unconditional edge of the same event class in the same stage. Edges keep their declared order in the compiled digest. Definitions with a null evaluator pin can use unconditional edges. Existing v2 outcome routes, completion policies and stored digests use their existing runtime.

## Predicates and outcomes

An `accepted` edge reads one declared top-level key of the current visit's accepted output. A `failed` edge requires a proved failure and has no predicate. Its fact records an explicit null output marker. Grant, resource and owner holds, unresolved effect outcomes, invalid data and interruption enter the shared hold path before routing.

| Predicate                                     | Output schema                                                          | Disposition                                                      |
| --------------------------------------------- | ---------------------------------------------------------------------- | ---------------------------------------------------------------- |
| `{"op":"present","key":"severity"}`           | A declared key of any type                                             | True for any present value, including `null`. False for absence. |
| `{"op":"eq","key":"severity","value":null}`   | String, safe integer, boolean or null, including unions of those types | Strict equality. Different scalar types compare false.           |
| `{"op":"ge","key":"findingsCount","value":1}` | Safe integer                                                           | Integer greater than or equal to the stated value.               |

A missing `eq` or `ge` operand holds at that edge before fallback. The runtime validates the accepted output against its pinned schema and compares its canonical digest before testing any edge. It records invalid or unconfirmed data as a hold. If no edge matches, an accepted event holds with `no_edge` and a proved failure ends failed. A chosen completed edge invokes the coordinator's export validation and completion policy. Its approval or hold is recorded alongside the route.

A deterministic producer can validate the findings array and put its length in `findingsCount` as a declared integer in the accepted output. The workflow can use these edges to enter `fixer` for nonempty findings and complete for empty findings.

```json
[
  {
    "id": "fix-findings",
    "on": "accepted",
    "when": { "op": "ge", "key": "findingsCount", "value": 1 },
    "to": { "stageId": "fixer" }
  },
  { "id": "skip-fixer", "on": "accepted", "to": { "end": "completed" } }
]
```

The same accepted data selects the same route. Whether the producer found the right issues is a separate evidence and review question. The dialect has no expressions, nested paths or length operators. The ADR's severity, nullable and failure routing examples use the same predicate and edge shapes. [Pipeline lifecycle ADR](../configurable-pipelines-lifecycle-design.md#gl-5-condition-fixture)

## Native registered operation route

Set the draft's `compilerProfile` to `native-workflow-operations-conditions@1` and use the exact registered operation pins. This opt-in uses `typed-conditions@1` and `router.typedConditions: 1`. The `native-workflow-operations@1` profile retains its original pins and unconditional routes.

Use two registered operation stages in the same Run with `maxVisits: 2` for the plan and `maxVisits: 1` for each stage. List the entry first. Its accepted edges are a single predicate to the second operation followed by an unconditional edge to `completed`. The second operation has one unconditional accepted edge to `completed`. A failed edge can only end `failed`. Stage inputs bind to typed Run inputs. Run outputs must pass binding validation for both completion paths.

```json
[
  {
    "id": "read-r1",
    "on": "accepted",
    "when": { "op": "eq", "key": "reportId", "value": "r1" },
    "to": { "stageId": "read" }
  },
  { "id": "skip-read", "on": "accepted", "to": { "end": "completed" } }
]
```

In the fixture, `fixture.write-report` exports the verified `reportId` after the report's owned readback. A confirmed `r1` enters the registered `fixture.read-report` once. A confirmed `r2` selects `skip-read`. The Run journal commits the evaluator, tested edges, accepted output digest and linked operation receipts with the chosen transition and visit ledger. An unknown write effect holds until authoritative reconciliation. An absent optional equality operand holds with `missing` in the decision receipt, and restore preserves that recorded hold. An incompatible predicate or manifest schema is refused during preview. Invalid result data holds at runtime.

Use the existing v3 workflow save, preview, owner publication, run and status entry points. `orca pipeline workflow status --api-version 3` returns the latest 32 committed route decisions under the same Run and workspace authorization. The records include tested edge dispositions, the evaluator revision, digests and linked receipt IDs. Provision the same local POSIX Git workspace, interpreter and project grants as for the registered operation lane. [Registered pipeline operations](pipeline-registered-operations.md#native-workflow-execution)

## Assembly interfaces

1. Use `PipelineEdge` from [pipeline-conditions.ts](../../src/shared/pipelines/v3/pipeline-conditions.ts) in the GL-3 stage schema. Permit `null` and `PIPELINE_CONDITION_EVALUATOR` in `WorkflowProfilePins.conditionEvaluator`. Remove the outcome-only two-edge cap and single-edge-per-class loop from v3. Preserve the existing raw size limit, compiler schema checks, binding analysis and reachability. Call `validatePipelineRouting(plan, pins, { properties, isAssignable })` from [pipeline-condition-validation.ts](../../src/shared/pipelines/v3/pipeline-condition-validation.ts) once the definition schemas and stage IDs are checked. Bind `properties(schema)` to `assertObjectSchema(schema, plan.$defs).properties` and `isAssignable(schema, target)` to `dataSchemaAssignable(schema, target, plan.$defs)`. The output schema supplies declarations and operand domains. The typed host profile pins the evaluator and `router.typedConditions: 1`. Legacy profiles retain their existing pins.
2. Call `decidePipelineTransition(input, data, complete)` from [pipeline-transition-decision.ts](../../src/main/runtime/pipelines/v3/pipeline-transition-decision.ts) after the existing acceptance and revision fences. Supply the immutable compiled plan, current scoped visit and invocation, binding pins, persisted visit ledger, and authoritative event or hold. Use `digestPipelineJson` for `data.digest` and the schema-3 value validator for `data.validateOutput` using the plan's `$defs`. Bind `complete` to the existing policy and causal export resolution using committed facts. Use `pipelineEntryBudget(plan, visits, stageId)` on initial admission and any authorized retry before reserving a visit. The per-stage and total limits count persisted entries, including retries. A route to an exhausted stage holds before reservation.
3. For GL-4, use `operationPipelineTransitionFact(subject, receipt, digestPipelineJson)` from [pipeline-operation-routing.ts](../../src/main/runtime/pipelines/v3/pipeline-operation-routing.ts) on the scoped durable receipt. Acceptance pins the candidate, accepted output digest, execution and effect receipts, source and build. Proved execution or postcondition failure needs a `not_applied` effect. Invalid producer output holds. Unknown and interrupted receipts cannot reserve a repair visit.
4. Call `initializePipelineDecisionSchema(db)` from [pipeline-decision-journal.ts](../../src/main/runtime/pipelines/v3/pipeline-decision-journal.ts) inside the existing pipeline SQLite migration. In the run mutation transaction, enforce the expected revision and exact request replay, write the stage fact and `PipelineDecisionJournal.record(decision)`, and persist the run revision/event. Reserve any next visit only from this decision and fence reservation in the same existing journal. A restart reads the committed decision by `(hostId, workspaceInstanceId, runId, runRevision)` using the input revision. It restores or acknowledges the already recorded route without fetching data again or consuming another visit. Exact duplicate records are idempotent. A different record at the same scoped input revision conflicts.
5. Use [PipelineDecisionRecord](../../src/shared/pipelines/v3/pipeline-decision-record.ts) as the typed result for the authorized run-history hook. The record contains the definition and evaluator pins, visit/invocation and accepted evidence, run and bound input digests, source visit pins for bindings, visited edges and dispositions, the checked budget and exact decision. Evidence and output bytes stay in their existing stores. Shared worker registration, authorized CLI/RPC exposure and capability discovery land with the coordinator assembly.

## Focused fixture

```sh
ORCA_BACKGROUND_LAUNCH=1 timeout 900 pnpm test src/main/runtime/pipelines/v3/pipeline-decision-fixture.test.ts --maxWorkers=2
ORCA_BACKGROUND_LAUNCH=1 timeout 900 pnpm test src/main/runtime/pipelines/v3/workflow-operation-routing.test.ts --maxWorkers=2
```

The findings fixture runs a schema-validated producer against SQLite. Empty findings complete, nonempty findings reserve one fixer visit, missing or invalid counts hold, and a repeated entry hits its visit limit. It reopens SQLite and reads the same decision without supplying the output a second time.

The native fixture publishes a release in a disposable store and runs the real registered interpreter, report transaction, resource claims and native settlement. It drops the write reply, reopens SQLite and restores the matched route without a second delivery. It checks the fallback, an absent operand and exact settlement replay. The wider host, remote and mobile paths and folder admission require separate verification.
