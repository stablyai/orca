import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runProcess } from '@orca/process-host'
import { afterEach, expect, it, vi } from 'vitest'
import { pipelineV2ReviewedFixture } from '../../../../shared/pipelines/v2/pipeline-v2.test-fixture'
import { PipelineV2Mutation } from '../../../../shared/pipelines/v2/pipeline-v2-mutations'
import { RpcDispatcher } from '../../rpc/dispatcher'
import { PIPELINE_V2_RECOVERY_METHODS } from '../../rpc/methods/pipelines/pipeline-v2-recovery-methods'
import { OrcaRuntimeService } from '../../orca-runtime'
import { PipelineStore } from '../pipeline-store'
import type { PipelineStorePort } from '../pipeline-store-port'
import { PipelineController } from '../pipeline-controller'
import { PipelineStoreWorkerClient } from '../pipeline-store-worker-client'
import {
  closePipelineWorkerStores,
  handlePipelineStoreRequest
} from '../pipeline-store-worker-entry'
import { inProcessWorker } from '../../../worker-threads/in-process-worker.test-fixture'
import {
  pipelineReviewCommit,
  pipelineSourceRevision,
  runPipelineChecks
} from '../pipeline-evidence'
import { pipelineV2AdmissionFixture, v2Mutation } from './pipeline-v2.test-fixture'
import { restorePipelineV2 } from './pipeline-v2-recovery'
import { pumpPipelineV2 } from './pipeline-v2-runtime'
import { runPipelineV2Checks } from './pipeline-v2-check-runner'
import { readPipelineV2ResponsePin } from './pipeline-v2-response'
import { pipelineV2CheckIdentity } from './pipeline-v2-check-effect'
import Database from '../../../sqlite/sync-database'

const unavailable = async () => {
  throw new Error('Unexpected native worker')
}
const ports = {
  sourceRevision: pipelineSourceRevision,
  reviewCommit: pipelineReviewCommit,
  checks: runPipelineV2Checks,
  startInvocation: unavailable,
  settlement: unavailable
}
const node = process.versions.bun ? 'node' : process.execPath
const posix = process.platform !== 'win32'
const invocationId = 'run-1:invocation:1'
const effectId = `pipeline-v2:${invocationId}`
const roots: string[] = []
const stores = new Set<PipelineStore>()
afterEach(() => {
  closePipelineWorkerStores()
  stores.forEach((store) => store.close())
  stores.clear()
  roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true }))
})

function open(file: string) {
  const store = new PipelineStore(file)
  stores.add(store)
  return store
}

function close(store: PipelineStore) {
  stores.delete(store)
  store.close()
}

async function fixture({
  exit = 0,
  incomplete = false,
  omitLastCheck = false,
  script
}: {
  exit?: number
  incomplete?: boolean
  omitLastCheck?: boolean
  script?: string
} = {}) {
  const root = mkdtempSync(join(tmpdir(), 'orca-check-recovery-'))
  roots.push(root)
  const path = join(root, 'checkout')
  const file = join(root, 'pipelines.sqlite')
  const marker = join(root, 'check-effects')
  const release = join(root, 'release-check')
  const childDone = join(root, 'descendant-done')
  mkdirSync(path)
  for (const args of [
    ['init', '--quiet'],
    [
      '-c',
      'user.name=Checks',
      '-c',
      'user.email=checks@example.com',
      'commit',
      '--allow-empty',
      '-m',
      'start'
    ]
  ]) {
    expect((await runProcess({ program: 'git', args, cwd: path })).code).toBe(0)
  }
  const template = pipelineV2ReviewedFixture()
  const checks = template.stages[2]
  if (checks.kind !== 'checks') {
    throw new Error('Expected checks stage')
  }
  checks.executor.checkIds = incomplete ? ['unit', 'lost'] : ['unit']
  checks.ownerGate.enabled = true
  checks.outcomes.forEach((outcome) => {
    outcome.target = { kind: 'finish' }
  })
  template.stages = [checks]
  template.completionPolicy = { kind: 'workflow_complete' }
  template.entryStageId = checks.id
  const store = open(file)
  const checkSnapshot = [
    {
      id: 'unit',
      program: node,
      args: [
        '-e',
        script ??
          `require('node:fs').appendFileSync(process.argv[1], ${JSON.stringify('started\n')}); process.exit(${exit})`,
        marker,
        release,
        childDone
      ],
      timeoutMs: 10000
    },
    ...(incomplete
      ? [{ id: 'lost', program: join(root, 'missing-program'), args: [], timeoutMs: 10000 }]
      : [])
  ]
  store.configureChecks('project-1', checkSnapshot)
  store.templatesV2.saveDraft({
    projectId: 'project-1',
    requestId: 'save',
    expectedRevision: 0,
    draft: template
  })
  store.templatesV2.publish({
    projectId: 'project-1',
    requestId: 'publish',
    expectedRevision: 1,
    draftId: template.id
  })
  const admission = pipelineV2AdmissionFixture(template)
  admission.workspace.path = path
  const sourceRevision = await pipelineSourceRevision(admission.workspace)
  store.createV2({
    ...admission,
    checkSnapshot: omitLastCheck ? checkSnapshot.slice(0, -1) : checkSnapshot,
    sourceRevision
  })

  return {
    store,
    file,
    path,
    marker,
    release,
    childDone,
    sourceRevision,
    async crash(boundary: 'effect' | 'candidate') {
      close(store)
      const child = await runProcess({
        program: node,
        args: [
          '--import',
          'tsx',
          fileURLToPath(new URL('./pipeline-v2-check-crash.fixture.ts', import.meta.url)),
          file,
          boundary
        ],
        timeoutMs: 15000
      })
      expect(child.code, child.stderr).toBe(73)
      return open(file)
    }
  }
}

function bindCheck(store: PipelineStore) {
  const { sourceRevision, definitionDigest } = store.getV2('run-1')
  v2Mutation(store, { kind: 'reserve', invocationId, purpose: 'stage', sourceRevision })
  store.claimEffect(effectId)
  return v2Mutation(store, {
    kind: 'bind',
    invocationId,
    dispatchId: invocationId,
    session: { kind: 'checks', sessionId: 'runtime-checks', compatibilityKey: definitionDigest }
  })
}

function runtimeFor(store: PipelineStorePort) {
  const runtime = new OrcaRuntimeService()
  const controller = new PipelineController(
    store,
    {
      sourceRevision: ports.sourceRevision,
      reviewCommit: ports.reviewCommit,
      checks: unavailable,
      start: unavailable,
      settled: unavailable
    },
    ports
  )
  const service = {
    store,
    controller,
    v2Ports: ports,
    assertWorkspace: async () => {},
    wake: () => {}
  }
  Object.defineProperty(runtime, 'pipelineRuntime', { value: service })
  const dispatcher = new RpcDispatcher({ runtime, methods: PIPELINE_V2_RECOVERY_METHODS })
  return {
    controller,
    service,
    async call(kind: 'reconcile' | 'retry', requestId: string, expectedRevision?: number) {
      return dispatcher.dispatch({
        id: requestId,
        authToken: 'test',
        method: `pipeline.v2.${kind}`,
        params: {
          id: 'run-1',
          projectId: 'project-1',
          expectedInstanceId: 'instance-1',
          expectedRuntimeId: runtime.getRuntimeId(),
          requestId,
          expectedRevision: expectedRevision ?? (await store.getV2('run-1')).revision
        }
      })
    }
  }
}

function restoreChecks(store: PipelineStore) {
  return restorePipelineV2(store, ports, runtimeFor(store).controller)
}

it.each(['startup', 'pump'])(
  'holds the durable unknown check after a real process and crash through %s',
  async (entry) => {
    const f = await fixture({ incomplete: true })
    const store = await f.crash('effect')
    const atCrash = store.getV2('run-1')
    expect(atCrash).toMatchObject({
      state: 'running',
      activeInvocationId: invocationId,
      candidates: []
    })
    expect(store.checkEffectV2(invocationId)).toMatchObject({
      kind: 'checks',
      effectId,
      invocationId,
      inputRevision: 0,
      sourceRevision: f.sourceRevision,
      process: 'unknown',
      outcome: { category: 'unknown', results: [{ id: 'unit', code: 0 }] }
    })
    await expect(readPipelineV2ResponsePin(store, atCrash.invocations[0])).resolves.toBeUndefined()
    const runtime = runtimeFor(store)
    await (entry === 'startup' ? restoreChecks(store) : runtime.controller.advance('run-1'))
    const held = store.getV2('run-1')
    expect(held).toMatchObject({
      state: 'reconciliation_required',
      activeInvocationId: invocationId
    })
    expect(await runtime.call('reconcile', 'no-reconcile')).toMatchObject({ ok: false })
    expect(await runtime.call('retry', 'no-retry')).toMatchObject({ ok: false })
    expect(store.receiptV2('run-1', 'no-reconcile')).toBeNull()
    expect(store.receiptV2('run-1', 'no-retry')).toBeNull()
    await runtime.controller.advance('run-1')
    expect(store.getV2('run-1')).toEqual(held)
    expect(held.visits).toHaveLength(1)
    expect(readFileSync(f.marker, 'utf8')).toBe('started\n')
  }
)

it.skipIf(!posix).each([
  { exit: 0, outcome: 'green', explicit: false },
  { exit: 4, outcome: 'red', explicit: true }
])(
  'recovers the exact $outcome candidate and preserves its owner gate after a crash',
  async ({ exit, outcome, explicit }) => {
    const f = await fixture({ exit })
    const store = await f.crash('candidate')
    const candidateId = store.getV2('run-1').invocations[0].candidateId
    expect(store.checkEffectV2(invocationId)).toMatchObject({
      process: 'terminated',
      terminationProof: 'posix_group_gone',
      outcome: { category: exit === 0 ? 'passed' : 'failed', results: [{ code: exit }] }
    })
    if (explicit) {
      const held = v2Mutation(store, { kind: 'uncertain', reason: 'fixture_crash_hold' })
      const runtime = runtimeFor(store)
      const accepted = await runtime.call('reconcile', 'known', held.revision)
      expect(accepted).toMatchObject({
        ok: true,
        result: { receipt: { kind: 'reconcile', acceptedRevision: held.revision + 1 } }
      })
      expect(await runtime.call('reconcile', 'known', held.revision)).toEqual(accepted)
    } else {
      await restoreChecks(store)
    }
    expect(store.getV2('run-1')).toMatchObject({
      state: explicit ? 'paused' : 'waiting_owner',
      waitReason: 'owner_gate',
      usedInvocations: 1,
      pendingDecision: { candidateId, proposedOutcomeId: outcome, sourceRevision: f.sourceRevision }
    })
    expect(readFileSync(f.marker, 'utf8')).toBe('started\n')
  }
)

it.skipIf(!posix)(
  'interrupts known completion when source changed and allows a fresh visit only by retry',
  async () => {
    const f = await fixture()
    const store = await f.crash('candidate')
    writeFileSync(join(f.path, 'changed'), 'source changed')
    await restoreChecks(store)
    expect(store.getV2('run-1')).toMatchObject({
      state: 'waiting_owner',
      waitReason: 'interrupted',
      reason: 'pipeline_source_changed',
      usedInvocations: 1
    })
    expect(store.getV2('run-1').pendingDecision).toBeUndefined()
    const runtime = runtimeFor(store)
    expect(await runtime.call('retry', 'known-retry')).toMatchObject({ ok: true })
    expect(store.getV2('run-1').visits).toHaveLength(2)
    expect(readFileSync(f.marker, 'utf8')).toBe('started\n')
    await runtime.controller.advance('run-1')
    expect(readFileSync(f.marker, 'utf8')).toBe('started\nstarted\n')
  }
)

it.skipIf(!posix)(
  'does not finish an unknown check when an older reconcile receipt is replayed',
  async () => {
    const f = await fixture()
    const store = await f.crash('candidate')
    const held = v2Mutation(store, { kind: 'uncertain', reason: 'fixture_crash_hold' })
    const runtime = runtimeFor(store)
    const prior = await runtime.call('reconcile', 'historical-reconcile', held.revision)
    expect(prior).toMatchObject({ ok: true })
    const oldUnknown = {
      ...held,
      revision: held.revision + 2,
      eventSequence: held.eventSequence + 2
    }
    const db = new Database(f.file)
    db.prepare('UPDATE pipeline_runs_v2 SET data = ? WHERE id = ?').run(
      JSON.stringify(oldUnknown),
      held.id
    )
    db.close()
    store.settleEffect(effectId, { processComplete: true, category: 'unknown' })
    expect(await runtime.call('reconcile', 'historical-reconcile', held.revision)).toMatchObject({
      ok: true,
      result: {
        receipt: { requestId: 'historical-reconcile' },
        run: { state: 'reconciliation_required' }
      }
    })
    expect(await runtime.call('retry', 'replayed-retry')).toMatchObject({ ok: false })
    expect(store.getV2('run-1')).toEqual(oldUnknown)
    expect(readFileSync(f.marker, 'utf8')).toBe('started\n')
  }
)

it('records positive no-start evidence when configuration preflight runs before every command', async () => {
  const f = await fixture({ incomplete: true, omitLastCheck: true })
  const store = await f.crash('effect')
  expect(store.checkEffectV2(invocationId)).toMatchObject({
    process: 'not_started',
    outcome: { category: 'unknown', results: [] }
  })
  await restoreChecks(store)
  expect(store.getV2('run-1')).toMatchObject({
    waitReason: 'interrupted',
    reason: 'pipeline_check_not_started',
    candidates: []
  })
  expect(await runtimeFor(store).call('retry', 'no-start-retry')).toMatchObject({ ok: true })
  expect(store.getV2('run-1').visits).toHaveLength(2)
  expect(existsSync(f.marker)).toBe(false)
})

it.each([
  { processComplete: true, category: 'unknown' },
  { processComplete: true },
  { processComplete: true, category: 'failed' },
  { state: 'ready' },
  undefined
])(
  'holds an ambiguous historical check effect (%j), including old interrupted rows',
  async (raw) => {
    const { store, file } = await fixture()
    const bound = bindCheck(store)
    if (raw !== undefined) {
      store.settleEffect(effectId, raw)
    }
    await restoreChecks(store)
    const runtime = runtimeFor(store)
    const held = store.getV2('run-1')
    expect(held.state).toBe('reconciliation_required')
    expect(await runtime.call('reconcile', 'old-reconcile')).toMatchObject({ ok: false })
    const oldInterrupted = v2Mutation(store, { kind: 'interrupted', invocationId })
    expect(await runtime.call('retry', 'old-retry')).toMatchObject({ ok: false })
    expect(store.getV2('run-1')).toEqual(oldInterrupted)
    expect(oldInterrupted.visits).toHaveLength(1)
    if (raw && 'processComplete' in raw) {
      // The identical boolean continues to drive the legacy v1 journal reader.
      store.claimEffect('legacy-v1-check')
      store.settleEffect('legacy-v1-check', raw)
      expect(store.completedCheckEffect('legacy-v1-check')).toBe(true)
    }
    if (raw && 'category' in raw && raw.category === 'unknown') {
      const db = new Database(file)
      db.prepare('UPDATE pipeline_runs_v2 SET data = ? WHERE id = ?').run(
        JSON.stringify({ ...oldInterrupted, invocations: [] }),
        bound.id
      )
      db.close()
      expect(await runtime.call('retry', 'old-without-identity')).toMatchObject({ ok: false })
      expect(store.getV2('run-1').visits).toHaveLength(1)
    }
  }
)

it.each([
  { shape: 'boolean', category: 'passed', code: 0, outcomeId: 'green' },
  { shape: 'boolean', category: 'failed', code: 4, outcomeId: 'red' },
  { shape: 'root-only typed', category: 'passed', code: 0, outcomeId: 'green' }
])(
  'holds a $shape $category result without a tree or group proof, even with a matching candidate',
  async ({ shape, category, code, outcomeId }) => {
    const { store, sourceRevision } = await fixture()
    const bound = bindCheck(store)
    const results = [{ id: 'unit', code, timedOut: false, outputTruncated: false }]
    const body = 'Old check candidate'
    store.settleEffect(
      effectId,
      shape === 'boolean'
        ? { processComplete: true, category }
        : {
            ...pipelineV2CheckIdentity(bound, bound.invocations[0]),
            process: 'terminated',
            outcome: { category, body, results }
          }
    )
    v2Mutation(store, {
      kind: 'submit',
      invocationId,
      dispatchId: invocationId,
      inputRevision: 0,
      sourceRevision,
      result: {
        status: 'result',
        outcomeId,
        summary: body,
        evidence: {
          stage: 'checks',
          results
        }
      }
    })
    await restoreChecks(store)
    const run = store.getV2('run-1')
    expect(run.state).toBe('reconciliation_required')
    expect(run.pendingDecision).toBeUndefined()
    expect(await runtimeFor(store).call('reconcile', 'old-result')).toMatchObject({ ok: false })
  }
)

it('rejects a copied typed receipt before reading native response or accepting an outcome', async () => {
  const { store } = await fixture()
  const bound = bindCheck(store)
  store.settleCheckEffectV2({
    ...pipelineV2CheckIdentity(bound, bound.invocations[0]),
    inputRevision: 42,
    process: 'terminated',
    terminationProof: 'posix_group_gone',
    outcome: {
      category: 'passed',
      body: 'Done',
      results: [{ id: 'unit', code: 0, timedOut: false, outputTruncated: false }]
    }
  })
  await restoreChecks(store)
  expect(store.getV2('run-1').state).toBe('reconciliation_required')
  expect(await runtimeFor(store).call('reconcile', 'copied-receipt')).toMatchObject({ ok: false })
})

it('keeps v1 check behavior for the same runner and rejects incomplete v2 business evidence after confirmed exit', async () => {
  const f = await fixture({ incomplete: true })
  const { store } = f
  const run = bindCheck(store)
  const { workspace, checkSnapshot } = run
  expect(
    await runPipelineChecks({ workspace, profile: { checks: ['unit'] } }, checkSnapshot)
  ).toMatchObject({ passed: true, uncertain: false })
  store.settleCheckEffectV2({
    ...pipelineV2CheckIdentity(run, run.invocations[0]),
    process: 'terminated',
    terminationProof: 'posix_group_gone',
    outcome: {
      category: 'unknown',
      body: 'Only unit finished',
      results: [{ id: 'unit', code: 0, timedOut: false, outputTruncated: false }]
    }
  })
  v2Mutation(store, { kind: 'uncertain', reason: 'fixture_crash_hold' })
  const runtime = runtimeFor(store)
  expect(await runtime.call('reconcile', 'incomplete')).toMatchObject({ ok: true })
  expect(store.getV2('run-1')).toMatchObject({
    state: 'waiting_owner',
    waitReason: 'interrupted',
    candidates: []
  })
  expect(await runtime.call('retry', 'terminated-retry')).toMatchObject({ ok: true })
  expect(readFileSync(f.marker, 'utf8')).toBe('started\n')
})

const waitForRelease = `
  const fs = require('node:fs');
  const limit = setTimeout(() => process.exit(2), 15000);
  const timer = setInterval(() => {
    if (fs.existsSync(process.argv[2])) {
      clearInterval(timer);
      clearTimeout(limit);
      if (process.argv[3]) fs.writeFileSync(process.argv[3], 'finished');
    }
  }, 10);
`

it.skipIf(!posix).each(['normal exit', 'SIGTERM'])(
  'holds a durable check when %s leaves an actual descendant in its group',
  async (exitKind) => {
    const f = await fixture({
      script: `
      const { spawn } = require('node:child_process');
      const fs = require('node:fs');
      const child = spawn(process.execPath, ['-e', ${JSON.stringify(waitForRelease)}, 'unused', ...process.argv.slice(2)], { stdio: 'ignore' });
      child.unref();
      fs.appendFileSync(process.argv[1], String(child.pid) + '\\n');
      ${exitKind === 'normal exit' ? 'process.exit(0)' : "process.kill(process.pid, 'SIGTERM')"};
    `
    })
    try {
      const store = await f.crash('effect')
      const starts = readFileSync(f.marker, 'utf8')
      const pid = Number(starts.trim())
      expect(process.kill(pid, 0)).toBe(true)
      expect(store.checkEffectV2(invocationId)).toMatchObject({
        process: 'unknown',
        outcome: { category: 'unknown', results: [{ code: exitKind === 'normal exit' ? 0 : null }] }
      })
      await restoreChecks(store)
      const runtime = runtimeFor(store)
      expect(await runtime.call('reconcile', 'child-alive-reconcile')).toMatchObject({ ok: false })
      expect(await runtime.call('retry', 'child-alive-retry')).toMatchObject({ ok: false })
      await pumpPipelineV2(runtime.service)
      expect(store.getV2('run-1')).toMatchObject({
        state: 'reconciliation_required',
        usedInvocations: 1
      })
      expect(store.getV2('run-1').visits).toHaveLength(1)
      expect(readFileSync(f.marker, 'utf8')).toBe(starts)
      expect(existsSync(f.childDone)).toBe(false)
    } finally {
      writeFileSync(f.release, '')
      if (existsSync(f.marker)) {
        await vi.waitFor(() => expect(readFileSync(f.childDone, 'utf8')).toBe('finished'))
      }
    }
  }
)

it.skipIf(!posix).each(['direct check', 'pump recovery'])(
  'keeps the owner decision after a committed settlement loses its reply in %s',
  async (mode) => {
    const f = await fixture()
    close(mode === 'direct check' ? f.store : await f.crash('candidate'))
    const { factory, controls } = inProcessWorker(handlePipelineStoreRequest)
    const client = new PipelineStoreWorkerClient(f.file, () => {}, factory)
    controls.crashesOn = (request) => {
      if (
        request.op !== 'commandV2' ||
        PipelineV2Mutation.parse(request.args[1]).command.kind !== 'settle'
      ) {
        return false
      }
      expect(handlePipelineStoreRequest(request).ok).toBe(true)
      closePipelineWorkerStores()
      return true
    }
    try {
      const runtime = runtimeFor(client.store)
      await (mode === 'direct check'
        ? runtime.controller.advance('run-1')
        : pumpPipelineV2(runtime.service))
      expect(controls.spawned).toBe(2)
    } finally {
      await client.store.close()
    }
    const reopened = open(f.file)
    await restoreChecks(reopened)
    const after = reopened.getV2('run-1')
    expect(after).toMatchObject({
      state: 'waiting_owner',
      waitReason: 'owner_gate',
      usedInvocations: 1
    })
    expect(after.activeInvocationId).toBeUndefined()
    expect(after.visits).toHaveLength(1)
    expect(reopened.eventsV2(after.id).events.map((event) => event.kind)).toEqual([
      'create',
      'reserve',
      'bind',
      'submit',
      'settle'
    ])
    expect(
      v2Mutation(reopened, { kind: 'decide', action: 'accept', ...after.pendingDecision }).state
    ).toBe('completed')
    expect(readFileSync(f.marker, 'utf8')).toBe('started\n')
  }
)

it.skipIf(!posix)(
  'keeps committed settlement when its receipt read also loses its reply',
  async () => {
    const f = await fixture()
    const store = await f.crash('candidate')
    const original = store.commandV2.bind(store)
    store.commandV2 = (...args) => {
      const committed = original(...args)
      if (PipelineV2Mutation.parse(args[1]).command.kind === 'settle') {
        throw new Error('pipeline_store_outcome_unknown')
      }
      return committed
    }
    vi.spyOn(store, 'receiptV2').mockImplementationOnce(() => {
      throw new Error('pipeline_store_outcome_unknown')
    })
    await pumpPipelineV2(runtimeFor(store).service)
    close(store)
    const reopened = open(f.file)
    expect(reopened.getV2('run-1')).toMatchObject({
      state: 'waiting_owner',
      waitReason: 'owner_gate',
      usedInvocations: 1
    })
    expect(reopened.eventsV2('run-1').events.at(-1)?.kind).toBe('settle')
    expect(readFileSync(f.marker, 'utf8')).toBe('started\n')
  }
)

it.skipIf(!posix)(
  'replays the atomic check reconcile after its committed reply is lost',
  async () => {
    const f = await fixture()
    const store = await f.crash('candidate')
    const held = v2Mutation(store, { kind: 'uncertain', reason: 'fixture_crash_hold' })
    close(store)
    const { factory, controls } = inProcessWorker(handlePipelineStoreRequest)
    const client = new PipelineStoreWorkerClient(f.file, () => {}, factory)
    controls.crashesOn = (request) => {
      if (
        request.op !== 'commandV2' ||
        PipelineV2Mutation.parse(request.args[1]).command.kind !== 'reconcile'
      ) {
        return false
      }
      expect(handlePipelineStoreRequest(request).ok).toBe(true)
      closePipelineWorkerStores()
      return true
    }
    try {
      const runtime = runtimeFor(client.store)
      expect(await runtime.call('reconcile', 'lost-reconcile', held.revision)).toMatchObject({
        ok: false
      })
      expect(await runtime.call('reconcile', 'lost-reconcile', held.revision)).toMatchObject({
        ok: true,
        result: {
          receipt: { acceptedRevision: held.revision + 1, kind: 'reconcile' },
          run: { state: 'paused', waitReason: 'owner_gate', revision: held.revision + 1 }
        }
      })
      expect(controls.spawned).toBe(2)
      expect(readFileSync(f.marker, 'utf8')).toBe('started\n')
    } finally {
      await client.store.close()
    }
  }
)

it.skipIf(!posix)(
  'restore shares the invocation lock with the pump running a live check',
  async () => {
    const f = await fixture({
      script: `
    require('node:fs').appendFileSync(process.argv[1], 'started\\n');
    ${waitForRelease}
  `
    })
    const runtime = runtimeFor(f.store)
    const pumping = pumpPipelineV2(runtime.service)
    try {
      await vi.waitFor(() => expect(existsSync(f.marker)).toBe(true))
      const bound = f.store.getV2('run-1')
      expect(bound).toMatchObject({
        activeInvocationId: invocationId,
        state: 'running',
        candidates: []
      })
      await restorePipelineV2(f.store, ports, runtime.controller)
      expect(f.store.getV2('run-1')).toEqual(bound)
    } finally {
      writeFileSync(f.release, '')
      await pumping
    }
    const after = f.store.getV2('run-1')
    expect(after).toMatchObject({
      state: 'waiting_owner',
      waitReason: 'owner_gate',
      usedInvocations: 1
    })
    expect(after.candidates).toHaveLength(1)
    expect(readFileSync(f.marker, 'utf8')).toBe('started\n')
  }
)
