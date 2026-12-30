import { Store } from '../../../persistence/loading-store/store'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createOrchestrationRpcHarness } from '../../rpc/methods/orchestration/rpc-test-harness'
import * as workerThreads from '../../../worker-threads/worker-thread-spawn'
import type { WorkerRequestTransport } from '../../../worker-threads/worker-thread-transport'
import { inProcessWorker } from '../../../worker-threads/in-process-worker.test-fixture'
import type { OrchestrationDb } from '../db/orchestration-db'
import { pipelineDriver } from './pipeline-driver'
import { pipelineCoordinatorHandle } from './pipeline-mailbox-owner'
import { pipelineRuns } from './store/pipeline-store-client'
import type { PipelineStageRow } from './store/pipeline-store-protocol'
import { closePipelineStore, handlePipelineStoreRequest } from './store/pipeline-store-worker-entry'
import { runManualPipeline } from './manual-pipeline'
import {
  closeOrchestrationReader,
  handleOrchestrationRead
} from '../db/reader-worker/orchestration-reader-entry'
import { pipelineStageKind } from './pipeline-attempts'
import { PipelineStore } from './store/pipeline-store'
import SyncDatabase from '../../../sqlite/sync-database'
import { validatePipeline } from '#shared/pipelines/validate-pipeline'
import { withPipelineApproved } from '#shared/pipelines/pipeline-trust'
import { pipelineSchema, type PipelineDefinition } from '#shared/pipelines/pipeline-schema'

const harness = createOrchestrationRpcHarness()
const directories: string[] = []
beforeEach(() => {
  const spawn = workerThreads.spawnWorkerThread
  const threads: { spawnWorkerThread(...args: Parameters<typeof spawn>): WorkerRequestTransport } =
    workerThreads
  vi.spyOn(threads, 'spawnWorkerThread').mockImplementation((entry, options) =>
    options.name === 'orca-pipeline-store'
      ? inProcessWorker(handlePipelineStoreRequest).factory()
      : options.name === 'orca-orchestration-reader'
        ? inProcessWorker(handleOrchestrationRead).factory()
        : spawn(entry, options)
  )
})
afterEach(async () => {
  harness.cleanup()
  closePipelineStore()
  closeOrchestrationReader()
  vi.restoreAllMocks()
  for (const directory of directories.splice(0)) {
    await rm(directory, { recursive: true, force: true })
  }
})

const definition = pipelineSchema.parse({
  version: 1,
  id: 'proof',
  name: 'Proof',
  stages: [
    {
      id: 'agent',
      type: 'agent',
      needs: [],
      agent: 'claude',
      model: 'sonnet',
      effort: 'high',
      permission: 'ask',
      worktree: 'current',
      prompt: 'Report completion'
    },
    { id: 'command', type: 'command', needs: ['agent'], run: 'echo done', timeoutMin: 1 }
  ]
})

async function directory(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), 'orca-pipeline-invariant-'))
  directories.push(path)
  return path
}

async function createRun(db: OrchestrationDb, pipeline: PipelineDefinition = definition) {
  const handle = pipelineCoordinatorHandle(pipeline.id)
  const run = db.runs.createRun({
    objective: pipeline.name,
    coordinatorHandle: handle,
    coordinatorPaneKey: handle
  })
  await pipelineRuns(db).createRun({
    run_id: run.id,
    pipeline_id: pipeline.id,
    source: 'user',
    def_hash: 'snapshot-hash',
    def_snapshot: JSON.stringify(pipeline),
    repo_id: 'proof-repo',
    worktree_id: 'folder:proof',
    stages: pipeline.stages.map((stage, index) => ({
      stageId: stage.id,
      taskId: `task_${run.id}_${index}`,
      kind: pipelineStageKind(stage),
      skipped: false
    }))
  })
  return run
}

/** The stage's Task as the driver creates it when the stage starts. */
async function startedStage(
  db: OrchestrationDb,
  runId: string,
  status: 'starting' | 'running'
): Promise<PipelineStageRow> {
  const [stage] = await pipelineRuns(db).stages(runId)
  db.tasks.createTask({ id: stage.task_id, runId, spec: 'stage work' })
  await pipelineRuns(db).setStage(stage, status, null)
  return stage
}

it('refuses a repository file changed after approval, including a trailing byte change', async () => {
  const root = await directory()
  const repo = {
    id: 'proof-repo',
    path: root,
    displayName: 'Proof',
    badgeColor: '',
    addedAt: 0,
    kind: 'folder' as const
  }
  const source =
    'version: 1\nid: proof\nname: Proof\nstages:\n  - id: command\n    type: command\n    needs: []\n    run: echo safe\n    timeoutMin: 1\n'
  await mkdir(join(root, '.orca/pipelines'), { recursive: true })
  await writeFile(join(root, '.orca/pipelines/proof.yaml'), source)
  const validated = validatePipeline(source)
  if (!validated.valid) {
    throw new Error(JSON.stringify(validated.diagnostics))
  }
  const trust = withPipelineApproved({}, repo.id, 'proof', validated.hash, false)
  const store = new Store({
    serializedState: JSON.stringify({
      settings: {},
      ui: { trustedOrcaHooks: trust },
      repos: [repo]
    })
  })
  const { runtime, db } = harness.setup(false, store, join(root, 'orchestration.db'))
  await expect(
    runManualPipeline(runtime, {
      id: 'proof',
      repo: 'id:proof-repo',
      worktree: `path:${root}`,
      dryRun: true
    })
  ).resolves.toMatchObject({ approved: true, dryRun: true })
  await writeFile(join(root, '.orca/pipelines/proof.yaml'), `${source}\n`)
  await expect(
    runManualPipeline(runtime, { id: 'proof', repo: 'id:proof-repo', worktree: `path:${root}` })
  ).rejects.toMatchObject({ code: 'invalid_argument', data: { effectsApplied: false } })
  expect(await pipelineRuns(db).listRuns(null)).toEqual([])
})

it('resumes an accepted start after a crash without creating a second Dispatch', async () => {
  const root = await directory()
  const { db, runtime } = harness.setup(false, null, join(root, 'orchestration.db'))
  const run = await createRun(db)
  const stage = await startedStage(db, run.id, 'starting')
  const started = db.workerStarts.createStartingWorkerDispatch({
    creator: { kind: 'system', starter: 'owner' },
    maxDepth: 2,
    taskId: stage.task_id,
    taskRunId: run.id,
    startOptions: { agent: 'claude' },
    runtimeEpoch: 'before-crash',
    mutationReceipt: {
      callerFingerprint: `pipeline:${run.id}`,
      requestId: 'agent:1',
      method: 'orchestration.workerStart',
      payloadHash: 'accepted-start'
    }
  })
  const reopened = harness.reopenDatabase()
  const driver = pipelineDriver(runtime, reopened)
  await driver.restore()
  await driver.wake(run.id)
  await driver.wake(run.id)
  expect(reopened.dispatches.getDispatchContext(stage.task_id)?.id).toBe(started.dispatch.id)
  expect((await pipelineRuns(reopened).stages(run.id)).map((row) => row.status)).toEqual([
    'failed',
    'pending'
  ])
  expect(reopened.workerDispatches.getWorkerDispatch(started.dispatch.id)?.state).toBe('failed')
  expect((await pipelineRuns(reopened).requireRun(run.id)).status).toBe('failed')
})

it('fences another terminal from binding, taking or acknowledging pipeline Run mail without effects', async () => {
  const root = await directory()
  const { db, ctx } = harness.setup(false, null, join(root, 'orchestration.db'))
  const run = await createRun(db)
  const mail = db.messages.insertMessage({
    runId: run.id,
    from: 'term_worker',
    to: `run:${run.id}`,
    type: 'status',
    subject: 'completion',
    body: 'not consumed'
  })
  await expect(
    harness.call('orchestration.runUse', { id: run.id, from: 'term_coord' }, ctx)
  ).rejects.toMatchObject({ code: 'consumer_fenced' })
  await expect(
    harness.call('orchestration.check', { terminal: 'term_coord', run: run.id }, ctx)
  ).rejects.toMatchObject({ code: 'consumer_fenced' })
  expect(await harness.call('orchestration.inbox', { run: run.id }, ctx)).toMatchObject({
    messages: [{ body: 'not consumed', read: 0 }]
  })
  expect(() =>
    db.runDeliveries.takeRunDelivery({
      runId: run.id,
      consumerGeneration: 1,
      taker: { kind: 'terminal', handle: 'term_coord' }
    })
  ).toThrow('belongs to its PipelineDriver')
  expect(() =>
    db.runDeliveries.acknowledgeRunDelivery({
      runId: run.id,
      consumerGeneration: 1,
      deliveryId: 'other-delivery',
      taker: { kind: 'terminal', handle: 'term_coord' }
    })
  ).toThrow('belongs to its PipelineDriver')
  expect(db.runs.getRun(run.id)).toMatchObject({
    consumer_generation: 1,
    coordinator_handle: pipelineCoordinatorHandle(definition.id)
  })
  expect(db.inbox.getMessageById(mail.id)).toMatchObject({ read: 0, delivered_at: null })
  expect(db.runDeliveries.getRunMailboxHistory(run.id).map((message) => message.body)).toEqual([
    'not consumed'
  ])
})

const commandOnly = (run: string): PipelineDefinition => ({
  ...definition,
  stages: [{ id: 'command', type: 'command', needs: [], run, timeoutMin: 1 }]
})

it('fails an interrupted command after reopening instead of executing it again', async () => {
  const root = await directory()
  const { db, runtime } = harness.setup(false, null, join(root, 'orchestration.db'))
  const run = await createRun(db, commandOnly('echo should-not-repeat'))
  const stage = await startedStage(db, run.id, 'running')
  db.dispatches.createDispatchContext({
    taskId: stage.task_id,
    assigneeHandle: 'pipeline-command:interrupted',
    creator: { kind: 'system' },
    maxDepth: 1
  })
  const reopened = harness.reopenDatabase()
  const driver = pipelineDriver(runtime, reopened)
  await driver.restore()
  await driver.wake(run.id)
  expect((await pipelineRuns(reopened).requireRun(run.id)).status).toBe('failed')
  expect(reopened.tasks.getTask(stage.task_id)).toMatchObject({
    status: 'failed',
    result: 'interrupted'
  })
  expect((await pipelineRuns(reopened).stages(run.id))[0]).toMatchObject({
    status: 'failed',
    result: '{"reason":"interrupted"}'
  })
})

it('keeps committed command success when restart interrupts its stage projection', async () => {
  const root = await directory()
  const { db, runtime } = harness.setup(false, null, join(root, 'orchestration.db'))
  const run = await createRun(db, commandOnly('echo done'))
  const stage = await startedStage(db, run.id, 'running')
  db.dispatches.createDispatchContext({
    taskId: stage.task_id,
    assigneeHandle: 'pipeline-command:completed',
    creator: { kind: 'system' },
    maxDepth: 1
  })
  db.taskStatus.updateTaskStatus(stage.task_id, 'completed', '{"code":0}')
  const reopened = harness.reopenDatabase()
  const driver = pipelineDriver(runtime, reopened)
  await driver.restore()
  await driver.wake(run.id)
  expect((await pipelineRuns(reopened).requireRun(run.id)).status).toBe('completed')
  expect(reopened.tasks.getTask(stage.task_id)).toMatchObject({
    status: 'completed',
    result: '{"code":0}'
  })
  expect((await pipelineRuns(reopened).stages(run.id))[0]).toMatchObject({ status: 'completed' })
})

it('lets only the first decision settle a waiting gate, then continues the Run', async () => {
  const root = await directory()
  const { db, runtime } = harness.setup(false, null, join(root, 'orchestration.db'))
  const gated: PipelineDefinition = {
    ...definition,
    stages: [{ id: 'gate', type: 'gate', needs: [], auto: [], manual: { when: 'always' } }]
  }
  const run = await createRun(db, gated)
  const driver = pipelineDriver(runtime, db)
  await driver.wake(run.id)
  const [waiting] = await pipelineRuns(db).stages(run.id)
  expect(waiting).toMatchObject({ kind: 'gate', status: 'waiting' })
  await Promise.allSettled([
    driver.gates.decide(run.id, 'gate', true, undefined),
    driver.gates.decide(run.id, 'gate', false, 'too late')
  ])
  await expect(driver.gates.decide(run.id, 'gate', false, undefined)).rejects.toThrow(
    'not waiting for a decision'
  )
  const [decided] = await pipelineRuns(db).stages(run.id)
  expect(decided.status).toBe('completed')
  expect(JSON.parse(decided.result!)).toEqual({ checks: [], decision: 'approved' })
  expect(db.tasks.getTask(waiting.task_id)?.status).toBe('completed')
  expect((await pipelineRuns(db).requireRun(run.id)).status).toBe('completed')
})

it('upgrades a pipeline database from before fix attempts without losing its stages', async () => {
  const path = join(await directory(), 'pipelines.db')
  const old = new SyncDatabase(path)
  old.exec(`
    CREATE TABLE pipeline_runs (run_id TEXT PRIMARY KEY, pipeline_id TEXT NOT NULL,
      source TEXT NOT NULL, def_hash TEXT NOT NULL, def_snapshot TEXT NOT NULL,
      trigger TEXT NOT NULL DEFAULT 'manual', status TEXT NOT NULL, spend_usd REAL,
      repo_id TEXT NOT NULL, worktree_id TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE TABLE pipeline_stage_runs (
      pipeline_run_id TEXT NOT NULL REFERENCES pipeline_runs(run_id) ON DELETE CASCADE,
      stage_id TEXT NOT NULL, attempt INTEGER NOT NULL DEFAULT 1, task_id TEXT NOT NULL UNIQUE,
      kind TEXT NOT NULL CHECK (kind IN ('agent', 'command')),
      status TEXT NOT NULL CHECK (status IN ('pending', 'starting', 'running', 'completed', 'failed', 'cancelled')),
      started_at TEXT, ended_at TEXT, result TEXT, PRIMARY KEY (pipeline_run_id, stage_id, attempt));
    INSERT INTO pipeline_runs (run_id, pipeline_id, source, def_hash, def_snapshot, status, repo_id, worktree_id)
      VALUES ('run_old', 'proof', 'user', 'hash', '{}', 'running', 'repo', 'worktree');
    INSERT INTO pipeline_stage_runs (pipeline_run_id, stage_id, task_id, kind, status, result)
      VALUES ('run_old', 'tests', 'task_old', 'command', 'failed', '{"code":1}');
  `)
  old.close()
  const store = PipelineStore.open(path)
  try {
    expect(store.stages('run_old')).toEqual([
      expect.objectContaining({
        task_id: 'task_old',
        status: 'failed',
        result: '{"code":1}',
        origin: null
      })
    ])
    store.addAttempts('run_old', [
      { stageId: 'gate', attempt: 1, taskId: 'task_gate', kind: 'gate', origin: {} }
    ])
    store.setStatus('run_old', 'failed', 'stopped')
    expect(store.getRun('run_old')).toMatchObject({ status: 'failed', reason: 'stopped' })
    expect(store.stages('run_old').map((stage) => stage.kind)).toEqual(['command', 'gate'])
  } finally {
    store.close()
  }
  const reopened = PipelineStore.open(path)
  expect(reopened.stages('run_old')).toHaveLength(2)
  reopened.close()
})
