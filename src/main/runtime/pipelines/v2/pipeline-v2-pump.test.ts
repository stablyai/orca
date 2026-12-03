import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { afterEach, expect, it, vi } from 'vitest'
import { PipelineV2Mutation } from '../../../../shared/pipelines/v2/pipeline-v2-mutations'
import { pipelineV2ReviewedFixture } from '../../../../shared/pipelines/v2/pipeline-v2.test-fixture'
import { inProcessWorker } from '../../../worker-threads/in-process-worker.test-fixture'
import { PipelineController } from '../pipeline-controller'
import { pipelineReviewCommit, pipelineSourceRevision } from '../pipeline-evidence'
import { PipelineStore } from '../pipeline-store'
import type { PipelineStorePort } from '../pipeline-store-port'
import { PipelineStoreWorkerClient } from '../pipeline-store-worker-client'
import {
  closePipelineWorkerStores,
  handlePipelineStoreRequest
} from '../pipeline-store-worker-entry'
import { runPipelineV2Checks } from './pipeline-v2-check-runner'
import type { PipelineV2Ports } from './pipeline-v2-execution'
import { pumpPipelineV2 } from './pipeline-v2-runtime'
import { fixtureSession, pipelineV2AdmissionFixture, v2Mutation } from './pipeline-v2.test-fixture'

const unavailable = async () => {
  throw new Error('Unexpected worker launch')
}

const ports: PipelineV2Ports = {
  sourceRevision: pipelineSourceRevision,
  reviewCommit: pipelineReviewCommit,
  checks: runPipelineV2Checks,
  startInvocation: unavailable,
  settlement: async () => 'reported'
}

function controllerFor(store: PipelineStorePort, v2Ports = ports) {
  return new PipelineController(
    store,
    {
      sourceRevision: ports.sourceRevision,
      reviewCommit: ports.reviewCommit,
      settled: unavailable,
      start: unavailable,
      checks: unavailable
    },
    v2Ports
  )
}

function submitFixtureAgent(store: PipelineStore, id: string, sourceRevision: string) {
  const invocationId = `${id}:fixture-agent`
  const reserved = store.internalV2(id, {
    kind: 'reserve',
    invocationId,
    purpose: 'stage',
    sourceRevision
  })
  store.internalV2(id, {
    kind: 'bind',
    invocationId,
    dispatchId: invocationId,
    session: fixtureSession
  })
  return store.internalV2(id, {
    kind: 'submit',
    invocationId,
    dispatchId: invocationId,
    inputRevision: reserved.invocations[0].inputRevision,
    sourceRevision,
    result: {
      status: 'result',
      outcomeId: 'done',
      summary: 'Ready for check',
      evidence: {
        stage: 'generic',
        statement: 'Fixture result',
        rationale: 'Ready for check',
        files: []
      }
    }
  })
}

afterEach(() => vi.restoreAllMocks())

it.skipIf(process.platform === 'win32').each(['post-advance read', 'stale workspace validation'])(
  'preserves the committed check owner gate after an agent snapshot sees a failed %s',
  async (failure) => {
    const root = mkdtempSync(join(tmpdir(), 'orca-pipeline-pump-'))
    const path = join(root, 'checkout')
    const marker = join(root, 'check-starts')
    const file = join(root, 'pipelines.sqlite')
    try {
      mkdirSync(path)
      for (const args of [
        ['init', '--quiet', '--template='],
        [
          '-c',
          'user.name=Checks',
          '-c',
          'user.email=checks@example.invalid',
          '-c',
          'commit.gpgsign=false',
          'commit',
          '--quiet',
          '--allow-empty',
          '-m',
          'start'
        ]
      ]) {
        const result = await runProcess({ program: 'git', args, cwd: path })
        expect(result.code, result.stderr).toBe(0)
      }
      const template = pipelineV2ReviewedFixture()
      const [agent, , check] = template.stages
      if (check.kind !== 'checks') {
        throw new Error('Expected a checks stage')
      }
      check.ownerGate.enabled = true
      check.outcomes.forEach((outcome) => {
        outcome.target = { kind: 'finish' }
      })
      template.stages = [agent, check]
      template.completionPolicy = { kind: 'workflow_complete' }
      const admission = pipelineV2AdmissionFixture(template)
      admission.workspace.path = path
      const sourceRevision = await pipelineSourceRevision(admission.workspace)
      const initial = new PipelineStore(file)
      try {
        initial.createV2({
          ...admission,
          sourceRevision,
          checkSnapshot: [
            {
              id: 'unit',
              program: process.versions.bun ? 'node' : process.execPath,
              timeoutMs: 10000,
              args: [
                '-e',
                'require("node:fs").appendFileSync(process.argv[1], "started\\n")',
                marker
              ]
            }
          ]
        })
        submitFixtureAgent(initial, admission.id, sourceRevision)
      } finally {
        initial.close()
      }

      let committed = false
      let lost = false
      const { factory, controls } = inProcessWorker(
        (request: Parameters<typeof handlePipelineStoreRequest>[0]) => {
          const reply = handlePipelineStoreRequest(request)
          if (reply.ok && request.op === 'commandV2') {
            const { command } = PipelineV2Mutation.parse(request.args[1])
            if (command.kind === 'settle' && command.invocationId === 'run-1:invocation:2') {
              committed = true
            }
          }
          return reply
        }
      )
      controls.crashesOn = (request) => {
        if (failure === 'post-advance read' && committed && !lost && request.op === 'getV2') {
          lost = true
          closePipelineWorkerStores()
          return true
        }
        return false
      }
      const { store } = new PipelineStoreWorkerClient(file, () => {}, factory)
      const controller = controllerFor(store)
      const sawAgent = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      const reportError = vi.spyOn(console, 'error').mockImplementation(() => {})
      const pumping = pumpPipelineV2({
        store,
        controller,
        assertWorkspace: async () => {
          sawAgent.resolve()
          await release.promise
          if (failure === 'stale workspace validation') {
            throw new Error('pipeline_workspace_instance_changed')
          }
        }
      })
      try {
        await sawAgent.promise
        await controller.advance(admission.id)
        expect((await store.getV2(admission.id)).stageId).toBe('checks')
        if (failure === 'stale workspace validation') {
          await controller.advance(admission.id)
        }
      } finally {
        release.resolve()
        await pumping
        await store.close()
      }
      expect(lost).toBe(failure === 'post-advance read')
      expect(committed).toBe(true)
      expect(reportError).toHaveBeenCalled()
      expect(readFileSync(marker, 'utf8')).toBe('started\n')

      const reopened = new PipelineStore(file)
      try {
        const after = reopened.getV2(admission.id)
        expect(after).toMatchObject({
          state: 'waiting_owner',
          waitReason: 'owner_gate',
          usedInvocations: 2
        })
        expect(after.activeInvocationId).toBeUndefined()
        expect(
          after.invocations.filter((invocation) => invocation.stageId === 'checks')
        ).toHaveLength(1)
        const events = reopened.eventsV2(after.id).events
        expect(
          events.filter((event) => event.kind === 'settle' && event.state === 'waiting_owner')
        ).toHaveLength(1)
        expect(events.at(-1)?.kind).toBe('settle')
        expect(
          v2Mutation(reopened, { kind: 'decide', action: 'accept', ...after.pendingDecision }).state
        ).toBe('completed')
      } finally {
        reopened.close()
      }
    } finally {
      closePipelineWorkerStores()
      rmSync(root, { recursive: true, force: true })
    }
  }
)

it('holds current workspace and advancement failures independently with exact invocation pins', async () => {
  const store = new PipelineStore(':memory:')
  try {
    const first = store.createV2(pipelineV2AdmissionFixture())
    const next = pipelineV2AdmissionFixture()
    const second = store.createV2({
      ...next,
      id: 'run-2',
      requestId: 'create-2',
      workspace: { ...next.workspace, instanceId: 'instance-2' }
    })
    const [a, b] = [first, second].map((run) =>
      submitFixtureAgent(store, run.id, run.sourceRevision)
    )
    expect(() =>
      store.commandV2(
        a.id,
        {
          requestId: 'wrong-pump-pin',
          expectedRevision: a.revision,
          expectedInstanceId: a.workspace.instanceId,
          command: { kind: 'uncertain', reason: 'pipeline_runtime_validation_failed' }
        },
        { currentVisitId: a.currentVisitId, activeInvocationId: b.activeInvocationId }
      )
    ).toThrow('pipeline_invocation_conflict')
    const reportError = vi.spyOn(console, 'error').mockImplementation(() => {})
    await pumpPipelineV2({
      store,
      controller: controllerFor(store, {
        ...ports,
        settlement: async () => {
          throw new Error('fixture_advance_failed')
        }
      }),
      assertWorkspace: async (workspace) => {
        if (workspace.instanceId === a.workspace.instanceId) {
          throw new Error('pipeline_workspace_instance_changed')
        }
      }
    })
    for (const before of [a, b]) {
      expect(store.getV2(before.id)).toMatchObject({
        state: 'reconciliation_required',
        reason: 'pipeline_runtime_validation_failed',
        revision: before.revision + 1,
        activeInvocationId: before.activeInvocationId,
        currentVisitId: before.currentVisitId
      })
    }
    expect(reportError).toHaveBeenCalledTimes(2)
  } finally {
    store.close()
  }
})
