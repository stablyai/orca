import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { RuntimeClient } from '../../../../cli/runtime/client'
import {
  PIPELINE_EVENT_STREAM_METHODS as methods,
  PipelineEventPage,
  PipelineEventSnapshot,
  PipelineEventStreamFrame,
  type PipelineEventSourceFact
} from '../../../../shared/pipelines/v2/pipeline-event-stream-contract'
import { pipelineV2TemplateFixture } from '../../../../shared/pipelines/v2/pipeline-v2.test-fixture'
import { encodePipelineJson } from '../../../../shared/pipelines/v3/canonical-json'
import { inProcessWorker } from '../../../worker-threads/in-process-worker.test-fixture'
import { PipelineStore } from '../../pipelines/pipeline-store'
import { openPipelineStoreFile } from '../../pipelines/pipeline-store-file'
import { PipelineStoreWorkerClient } from '../../pipelines/pipeline-store-worker-client'
import {
  closePipelineWorkerStores,
  handlePipelineStoreRequest
} from '../../pipelines/pipeline-store-worker-entry'
import {
  pipelineV2AdmissionFixture,
  settleV2Stage,
  v2Mutation
} from '../../pipelines/v2/pipeline-v2.test-fixture'
import { PipelineOperationJournal } from '../../pipelines/v3/pipeline-operation-journal'
import { PipelineParallelJournal } from '../../pipelines/v3/pipeline-parallel-journal'
import { pinParallelInputs } from '../../pipelines/v3/pipeline-parallel-inputs'
import type { FixtureReportTarget } from '../../pipelines/v3/pipeline-fixture-reports'
import { OrcaRuntimeService } from '../../orca-runtime'
import { PIPELINE_EVENT_METHODS } from '../methods/pipelines/pipeline-event-stream-methods'
import { OrcaRuntimeRpcServer } from './runtime-rpc'

it('replays scoped source facts across a journal reopen with contiguous cursors and current Run fences', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-pipeline-sources-'))
  const file = join(root, 'runs.sqlite')
  let store = new PipelineStore(file)
  let db = openPipelineStoreFile(file)
  const transport = inProcessWorker(handlePipelineStoreRequest)
  const worker = new PipelineStoreWorkerClient(file, () => {}, transport.factory)
  const runtime = new OrcaRuntimeService()
  Object.defineProperty(runtime, 'pipelineRuntime', {
    value: { store: worker.store, assertWorkspace: async () => {} }
  })
  const server = new OrcaRuntimeRpcServer({
    runtime,
    userDataPath: root,
    enableWebSocket: true,
    wsPort: 0,
    methods: [...PIPELINE_EVENT_METHODS]
  })
  const controller = new AbortController()
  try {
    const template = pipelineV2TemplateFixture()
    template.stages = [template.stages[0]]
    template.stages[0].outcomes[0].target = { kind: 'finish' }
    const run = store.createV2(pipelineV2AdmissionFixture(template))
    const { id: workspaceId, instanceId: workspaceInstanceId, hostId, projectId } = run.workspace
    const selector = { id: run.id, projectId, expectedInstanceId: workspaceInstanceId }
    await server.start()
    const client = new RuntimeClient(root, 3000, null, null)
    const snapshot = async () =>
      PipelineEventSnapshot.parse((await client.call(methods.snapshot, selector)).result)
    const cursor = (await snapshot()).watermark
    expect(cursor.sequence).toBe(1)

    v2Mutation(store, { kind: 'pause', reason: 'private-operator-note' })
    const codec = {
      encode: encodePipelineJson,
      decode: JSON.parse,
      validateSchema: () => {},
      validateValue: () => {}
    }
    let operations = new PipelineOperationJournal(db, codec)
    const digest = 'a'.repeat(64)
    const target: FixtureReportTarget = {
      hostId,
      namespace: 'fixture.report',
      slot: { workspaceInstanceId, key: '/private-target-path' },
      expected: { kind: 'absent' }
    }
    const owner = {
      runId: run.id,
      visitId: run.currentVisitId,
      invocationId: 'invocation-1',
      effectId: 'effect-1',
      attemptId: 'attempt-1'
    }
    const { receipt } = operations.reserve({
      invocation: {
        ...owner,
        hostId,
        workspaceInstanceId,
        projectId,
        requestId: 'operation-request-1',
        idempotencyKey: 'operation-request-1',
        definitionDigest: digest,
        sourceDigest: digest,
        buildDigest: digest,
        runRevision: 1
      },
      request: {
        operation: { id: 'fixture.report', revision: 1, digest },
        intent: 'write',
        targetPin: target,
        inputs: { text: 'private-operation-input' }
      },
      requestText: 'private-command',
      payloadDigest: digest
    })
    const resources = store.resourcesV3.journal
    resources.acquire(
      { ...owner, runId: 'other-run', invocationId: 'other-invocation' },
      { ...target, slot: { ...target.slot, key: 'other-target' } }
    )
    const claim = resources.acquire(owner, target)
    if (claim.code !== 'acquired') {
      throw new Error(claim.code)
    }
    let parallel = new PipelineParallelJournal(db, encodePipelineJson)
    const { runId, visitId } = owner
    const { stageId } = run
    const parallelScope = {
      runId,
      visitId,
      stageId,
      workspaceId,
      hostId,
      projectId,
      workspaceInstanceId
    }
    const plan = {
      kind: 'foreach',
      itemsInput: 'items',
      itemKey: 'key',
      body: { stageId, workspace: { kind: 'current' } },
      concurrency: 1,
      join: { acceptance: 'all-complete', onFailure: 'hold', empty: 'hold' }
    } as const
    const pins = pinParallelInputs(
      encodePipelineJson,
      plan,
      { items: [{ key: 'private-foreach-key', text: 'private-branch-input' }] },
      () => ({ stageDigest: digest, sourceCommit: null, dependencyDigests: {} })
    )
    parallel.sync(parallelScope, plan, pins, 0)
    const [attempt] = parallel.reserve(parallelScope, 1)

    const page = async (start: typeof cursor, limit = 50) =>
      PipelineEventPage.parse(
        (await client.call(methods.page, { ...selector, cursor: start, limit })).result
      )
    const first = await page(cursor, 2)
    expect(first.watermark.sequence).toBe(6)
    expect(first.events.map((event) => [event.cursor.sequence, event.type])).toEqual([
      [2, 'event'],
      [3, 'source']
    ])
    const rest = await page(first.events[1].cursor)
    const initialFacts = [...first.events, ...rest.events]
    expect(initialFacts.slice(1).map((event) => event.link?.origin)).toEqual([
      'pipeline-operation-effects',
      'resources',
      'parallel',
      'parallel'
    ])

    store.close()
    db.close()
    closePipelineWorkerStores()
    store = new PipelineStore(file)
    db = openPipelineStoreFile(file)
    operations = new PipelineOperationJournal(db, codec)
    parallel = new PipelineParallelJournal(db, encodePipelineJson)
    db.prepare(
      'INSERT INTO pipeline_operation_facts (run_id, fact) SELECT run_id, fact FROM pipeline_operation_facts WHERE run_id = ?'
    ).run(run.id)
    v2Mutation(store, { kind: 'resume' })
    settleV2Stage(store)
    const terminal = await snapshot()
    expect(terminal.watermark).toEqual({ scope: cursor.scope, sequence: 11 })
    expect(terminal.run).toMatchObject({ revision: 6, state: 'completed' })

    const delayed: PipelineEventSourceFact[] = []
    let wrote = false
    await client
      .followPipelineEvents(
        { ...selector, cursor: terminal.watermark },
        {
          signal: controller.signal,
          onFrame: (raw) => {
            const frame = PipelineEventStreamFrame.parse(raw)
            if (frame.type === 'heartbeat' && !wrote) {
              wrote = true
              operations.update(receipt, {
                phase: 'settled',
                disposition: 'blocked',
                reason: 'private-source-reason'
              })
              store.resourcesV3.journal.release(claim.claim, { state: 'unknown' })
              parallel.bindWorkspace(attempt.selector, {
                ownership: 'borrowed',
                id: workspaceId,
                instanceId: workspaceInstanceId,
                hostId,
                projectId
              })
              parallel.settle(attempt.selector, {
                state: 'complete',
                evidence: [{ receiptId: 'result-1', digest }],
                usage: null,
                output: { body: 'private-result-body' }
              })
            }
            if (frame.type === 'source') {
              delayed.push(frame)
              if (delayed.length === 4) {
                controller.abort()
              }
            }
          }
        }
      )
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          throw error
        }
      })
    expect(
      delayed.map((event) => [event.cursor.sequence, event.source.kind, event.source.state])
    ).toEqual([
      [12, 'operation', 'unknown'],
      [13, 'resource', 'unknown'],
      [14, 'parallel', 'unknown'],
      [15, 'parallel', 'complete']
    ])
    expect(delayed.every(({ run }) => JSON.stringify(run) === JSON.stringify(terminal.run))).toBe(
      true
    )
    const replay = await page(cursor)
    expect(replay.events.slice(0, 5)).toEqual(initialFacts)
    expect(replay.events.slice(-4)).toEqual(delayed)
    expect(replay.events.find((event) => event.type === 'terminal')?.cursor.sequence).toBe(11)
    expect(JSON.stringify(replay)).not.toMatch(/private-|other-invocation/)
    expect(await snapshot()).toEqual({
      ...terminal,
      watermark: { scope: cursor.scope, sequence: 15 }
    })
    const refusals = await Promise.all([
      client.call(methods.page, {
        ...selector,
        cursor: { ...cursor, scope: { ...cursor.scope, hostId: 'other-host' } }
      }),
      client.call(methods.page, { ...selector, cursor, expectedInstanceId: 'other-instance' }),
      client.call(methods.page, { ...selector, cursor, projectId: 'other-project' })
    ])
    expect(refusals.map(({ result }) => result)).toEqual([
      { schemaVersion: 1, type: 'error', code: 'pipeline_cursor_scope_mismatch' },
      { schemaVersion: 1, type: 'error', code: 'pipeline_workspace_instance_changed' },
      { schemaVersion: 1, type: 'error', code: 'pipeline_workspace_instance_changed' }
    ])
  } finally {
    controller.abort()
    await server.stop()
    await worker.store.close()
    db.close()
    store.close()
    rmSync(root, { recursive: true, force: true })
  }
})
