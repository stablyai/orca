import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { expect, it, vi } from 'vitest'
import { RuntimeClient } from '../../../../cli/runtime/client'
import {
  digestPipelineJson,
  encodePipelineJson
} from '../../../../shared/pipelines/v3/canonical-json'
import type { WorkflowDraft } from '../../../../shared/pipelines/v3/workflow-contract'
import { WORKFLOW_MIXED_PROFILE } from '../../../../shared/pipelines/v3/workflow-mixed-profile'
import type { PipelineV2Receipt } from '../../../../shared/pipelines/v2/pipeline-v2-results'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { createOrchestrationRpcHarness } from '../../rpc/methods/orchestration/rpc-test-harness'
import { OrcaRuntimeRpcServer } from '../../rpc/server/runtime-rpc'
import { PipelineStore } from '../pipeline-store'
import { PipelineController } from '../pipeline-controller'
import { pipelineReviewCommit, pipelineSourceRevision } from '../pipeline-evidence'
import { partialRuntimeStore, storeRepo } from '../testing/pipeline-runtime-store.test-fixture'
import { advancePipelineV2, type PipelineV2Ports } from '../v2/pipeline-v2-execution'
import { createPipelineOwnerActions } from '../v2/pipeline-v2-owner-actions'
import { pipelineV2ResponsePorts } from '../v2/pipeline-v2-response-ports'
import { finishPipelineV2ResponseRecovery } from '../v2/pipeline-v2-response-recovery'
import { pipelineV2NativeSettlement } from '../v2/pipeline-v2-native-settlement'
import { restorePipelineV2 } from '../v2/pipeline-v2-recovery'
import { pipelineV2RuntimePorts } from '../v2/pipeline-v2-runtime'
import type { PipelineV2LaunchEnvironment } from '../v2/pipeline-v2-launch'
import { statusNativeWorkflow } from './workflow-native-lanes'
import { startWorkflowModel, assertWorkflowModelExecutorAvailable } from './workflow-model-runtime'
import { readWorkflowEngineBinding } from './workflow-native-run-binding'
import { workflowOperationHost } from './workflow-operation-host'
import {
  workflowOperationDispatch,
  type WorkflowOperationEnvironment
} from './workflow-operation-runtime'
import { workflowEffectId } from './workflow-operation-decision'
import { statusWorkflowOperation } from './workflow-operation-status'
import { PipelineResourceService } from './pipeline-resource-service'
import { PipelineDecisionJournal } from './pipeline-decision-journal'
import Database from '../../../sqlite/sync-database'
import {
  scriptedWorkflowRequestId as requestMessageId,
  readScriptedWorkflowSnapshot,
  startScriptedWorkflowDispatch
} from '../testing/pipeline-native-response.test-fixture'

const projectId = 'fixture-project'
const scoreDigest = '60ba8907b0c47fdf691e552252fb88c186c3a4eb1df04536d2d36f2c212db395'
const closed = { type: 'object', additionalProperties: false } as const
const inputs = { ...closed, properties: { count: { type: 'integer' as const } } }
const output = {
  ...closed,
  properties: { score: { type: 'integer' as const } },
  required: ['score']
}
const document: WorkflowDraft = {
  projectId,
  draftId: 'score-draft',
  draftRevision: 1,
  releaseId: 'score',
  compilerProfile: 'native-workflow@1',
  operations: {},
  plan: {
    $defs: {},
    inputSchema: inputs,
    outputSchema: output,
    outputs: {
      score: { from: 'acceptedStage', stageId: 'score', visit: 'causalLatest', key: 'score' }
    },
    workspaceIsolation: 'reuseRunWorkspace',
    completionPolicy: 'workflow_complete',
    entryStageId: 'score',
    maxVisits: 1,
    stages: [
      {
        id: 'score',
        kind: 'model',
        maxVisits: 1,
        inputs: { count: { from: 'runInput', key: 'count', default: 7 } },
        inputSchema: { ...inputs, required: ['count'] },
        outputSchema: output,
        executor: { agent: 'codex', model: { kind: 'default' }, session: { kind: 'fresh' } },
        independent: false,
        evidenceProtocol: 'pinned-chat@1',
        prompt: 'Echo the count as the score.',
        acceptance: { ownerGate: true },
        recovery: { unknown: 'reconcile', interrupted: 'ownerRetry' },
        edges: [{ id: 'finish', on: 'accepted', to: { end: 'completed' } }]
      }
    ]
  }
}

const reportOutput = { reportId: 'r2', text: 'owner accepted report' }

function mixedDocument(config: string): WorkflowDraft {
  const operation = workflowOperationHost(config).snapshot.body.manifests.find(
    ({ id }) => id === 'fixture.write-report'
  )!
  const model = document.plan.stages[0]
  if (model.kind !== 'model') {
    throw new Error('Fixture model expected')
  }
  const empty = { ...closed, properties: {} }
  const reportId = { enum: ['r1', 'r2', 'r3'] }
  const report = { ...empty, properties: { reportId }, required: ['reportId'] }
  const write = {
    ...report,
    properties: { reportId, text: { type: 'string' as const, minLength: 1, maxLength: 128 } },
    required: ['reportId', 'text']
  }
  const fromStage = (stageId: string, key: string) => ({
    from: 'acceptedStage' as const,
    stageId,
    visit: 'causalLatest' as const,
    key
  })
  const deterministic = { maxVisits: 1, acceptance: { ownerGate: false }, recovery: model.recovery }
  return {
    ...document,
    compilerProfile: WORKFLOW_MIXED_PROFILE.id,
    operations: { write: operation },
    plan: {
      ...document.plan,
      maxVisits: 2,
      outputSchema: write,
      outputs: { reportId: fromStage('write', 'reportId'), text: fromStage('score', 'text') },
      stages: [
        {
          ...model,
          prompt: 'Prepare a report.',
          outputSchema: write,
          edges: [{ id: 'write-report', on: 'accepted', to: { stageId: 'write' } }]
        },
        {
          ...deterministic,
          id: 'write',
          kind: 'operation',
          target: { namespace: 'fixture.report', selector: 'runWorkspace' },
          inputs: { reportId: fromStage('score', 'reportId'), text: fromStage('score', 'text') },
          inputSchema: write,
          outputSchema: report,
          edges: [{ id: 'done', on: 'accepted', to: { end: 'completed' } }]
        }
      ]
    }
  }
}

async function proveNativeWorkflow(mixed: boolean) {
  const root = await mkdtemp(join(tmpdir(), 'orca-model-workflow-'))
  const file = join(root, 'pipeline.sqlite')
  const rpc = createOrchestrationRpcHarness()
  const { runtime, db } = rpc.setup(false, null, join(root, 'orchestration.sqlite'))
  let store = new PipelineStore(file)
  let server: OrcaRuntimeRpcServer | undefined
  try {
    const config = mixed
      ? encodePipelineJson({
          interpreter: {
            path: process.execPath,
            installationId: 'test-node',
            sha256: createHash('sha256')
              .update(await readFile(process.execPath))
              .digest('hex')
          },
          projects: { [projectId]: ['fixture.report.write'] }
        })
      : undefined
    if (config) {
      vi.stubEnv('ORCA_PIPELINE_FIXTURE_CONFIG', config)
    }
    const draft = config ? mixedDocument(config) : document
    const path = join(root, 'project')
    await mkdir(path)
    for (const args of [
      ['init', '--quiet'],
      [
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=fixture@example.test',
        'commit',
        '--allow-empty',
        '-qm',
        'Start'
      ]
    ]) {
      expect((await runProcess({ program: 'git', args, cwd: path })).code).toBe(0)
    }
    const worktree = {
      id: `${projectId}::${path}`,
      instanceId: 'workspace-1',
      repoId: projectId,
      path,
      isArchived: false
    }
    const environment = () => ({
      store,
      templates: store.templatesV3,
      sourceRevision: pipelineSourceRevision,
      assertWorkspace: async () => {},
      wake: () => {}
    })
    let writes = 0
    const readHostConfig = () => config
    const operations = (): WorkflowOperationEnvironment => ({
      ...environment(),
      readHostConfig,
      resources: new PipelineResourceService(store.resourcesV3, async (id) =>
        id === worktree.id ? { ...worktree, projectId, hostId: 'local', kind: 'git' } : undefined
      ),
      reports: store.resourcesV3.reports,
      operations: store.operationsV3,
      lookupClaim: async (...args) => store.workflowOperationClaim(...args),
      settle: async (input) => store.settleWorkflowOperation(input),
      writeReport: async (input) => {
        writes++
        const result = store.writeWorkflowOperationReport(input)
        expect(result.code).toBe('applied')
        throw new Error('Fixture lost the report write reply after commit')
      }
    })
    Object.defineProperty(runtime, 'pipelineRuntime', {
      value: {
        get store() {
          return store
        },
        assertWorkspace: environment().assertWorkspace,
        wake: environment().wake
      }
    })
    let selected = 'fixture-model-a'
    const launch: PipelineV2LaunchEnvironment = {
      get settings() {
        return { agentLaunchChoices: { codex: { model: selected } } }
      },
      chatSupport: async () => ({ supported: true }),
      catalog: async () => ({
        origin: 'probe',
        fetchedAt: 1,
        listingNamesConfiguredModel: true,
        models: ['fixture-model-a', 'fixture-model-b'].map((id) => ({
          id,
          label: id,
          isDefault: id === selected,
          efforts: []
        }))
      })
    }
    const library = store.templatesV3
    library.saveDraft({
      projectId,
      expectedRevision: 0,
      requestId: 'save',
      jsonText: encodePipelineJson(draft)
    })
    const preview = library.preview({ projectId, draftId: document.draftId, expectedRevision: 1 })
    const {
      preview: { key, compiledDigest: digest }
    } = library.publish({ projectId, requestId: 'publish', previewId: preview.previewId })
    const start = { pin: { key, digest }, requestId: 'score-one', jsonText: '{}' }
    if (mixed) {
      await expect(
        startWorkflowModel(environment(), () => launch, start, worktree)
      ).rejects.toThrow('pipeline_contract_unsupported workflow.mixedLinear@1')
    }
    const { runId } = await startWorkflowModel(
      environment(),
      () => launch,
      start,
      worktree,
      readHostConfig
    )
    selected = 'fixture-model-b'
    await startWorkflowModel(
      environment(),
      () => {
        throw new Error('Replayed admission probed a new executor')
      },
      start,
      worktree,
      readHostConfig
    )
    expect(store.getV2(runId).effectiveExecutors.score).toMatchObject({
      agent: 'codex',
      model: 'fixture-model-a',
      surface: 'chat'
    })

    let sends = 0
    let prompt = ''
    let responseText = ['{"score":7}']
    const host = {
      deps: {},
      currentWorkAtRest: async () => ({ allowsObservation: () => true, working: () => false }),
      conversation: async () => ({
        journal: {
          reads: {
            operationWindow: async () => ({
              snapshot: readScriptedWorkflowSnapshot(prompt, responseText)
            }),
            input: async () => ({ answer: false })
          }
        }
      })
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: This scripted host implements both read-only observer calls; the fixture never uses provider launch.
    setStructuredAgentSessionHost(host as unknown as StructuredAgentSessionHost)
    const responsePorts = pipelineV2ResponsePorts(runtime)
    const nativePorts = () => pipelineV2RuntimePorts(runtime, environment().assertWorkspace, store)
    const ports: PipelineV2Ports = {
      ...responsePorts,
      sourceRevision: pipelineSourceRevision,
      reviewCommit: pipelineReviewCommit,
      settlement: async (...args) =>
        pipelineV2NativeSettlement(runtime.getOrchestrationDb(), ...args),
      definitionEnabled: (run) => nativePorts().definitionEnabled!(run),
      checks: (run, ids) => nativePorts().checks(run, ids),
      startInvocation: async (request, spec, prepared) => {
        sends += 1
        prompt = spec
        await assertWorkflowModelExecutorAvailable(store.templatesV3, store.getV2(runId), launch)
        return startScriptedWorkflowDispatch(db, worktree.id, request, spec, prepared)
      },
      completeResponse: async (...args) => {
        await responsePorts.completeResponse!(...args)
        throw new Error('Simulated lost return after native report commit')
      }
    }
    await advancePipelineV2(store, ports, runId)
    expect(prompt).toContain('Bound workflow inputs (data):\n{"count":7}')
    const started = store.getV2(runId)
    expect(started).toMatchObject({ state: 'running', invocations: [{ state: 'running' }] })
    const invocation = started.invocations[0]
    for (const bad of [
      ['{"score":7e0}'],
      ['{"score":7,"\\u0073core":8}'],
      ['{"score":', '7}'],
      ['{"score":7,"outcomeId":"invented"}']
    ]) {
      responseText = bad
      expect(await responsePorts.response!(invocation, requestMessageId)).toMatchObject({
        state: 'interrupted',
        observation: { category: 'malformed_result' }
      })
    }
    responseText = [mixed ? encodePipelineJson(reportOutput) : ' {"score":7}\n']
    await advancePipelineV2(store, ports, runId)
    expect(store.getV2(runId)).toMatchObject({
      state: 'reconciliation_required',
      usedInvocations: 1
    })
    store.close()
    store = new PipelineStore(file)
    const reopened = rpc.reopenDatabase()
    setStructuredAgentSessionHost(null)
    const recovered = await finishPipelineV2ResponseRecovery(
      store,
      { ...ports, ...pipelineV2ResponsePorts(runtime) },
      store.getV2(runId)
    )
    const { pendingDecision } = recovered
    expect(pendingDecision?.proposedOutcomeId).toBe('accepted')
    expect(await statusNativeWorkflow(environment(), projectId, runId)).not.toHaveProperty(
      'outputs'
    )

    const accept = () =>
      createPipelineOwnerActions({
        ...environment(),
        getRuntimeId: () => 'fixture-runtime'
      }).resolveDecision({
        id: runId,
        workspaceId: worktree.id,
        projectId,
        expectedRuntimeId: 'fixture-runtime',
        mutation: {
          requestId: 'accept',
          expectedRevision: recovered.revision,
          expectedInstanceId: worktree.instanceId,
          command: { ...pendingDecision!, kind: 'decide', action: 'accept' }
        }
      })
    const edit = join(path, 'changed')
    await writeFile(edit, 'changed after launch')
    await expect(accept()).rejects.toThrow('pipeline_source_changed')
    await rm(edit)
    const receipt = await accept()
    expect(await accept()).toEqual(receipt)
    if (mixed) {
      const unavailable = async () => {
        throw new Error('Legacy pipeline invoked')
      }
      const controller = () =>
        new PipelineController(
          store,
          {
            start: unavailable,
            settled: unavailable,
            checks: unavailable,
            sourceRevision: pipelineSourceRevision,
            reviewCommit: pipelineReviewCommit
          },
          { ...ports, workflowOperation: workflowOperationDispatch(operations()) }
        )
      expect(writes).toBe(0)
      const paused = store.getV2(runId)
      expect(paused).toMatchObject({ state: 'paused', stageId: 'write' })
      vi.spyOn(runtime, 'requireStore').mockReturnValue(
        partialRuntimeStore({
          getRepo: (id) => (id === projectId ? storeRepo({ id, path, kind: 'git' }) : undefined)
        })
      )
      server = new OrcaRuntimeRpcServer({
        runtime,
        userDataPath: root,
        enableWebSocket: true,
        wsPort: 0
      })
      await server.start()
      const client = new RuntimeClient(root, 3000, null, null)
      const resumeRequest = {
        id: runId,
        projectId,
        expectedInstanceId: worktree.instanceId,
        expectedRuntimeId: runtime.getRuntimeId(),
        expectedRevision: paused.revision,
        requestId: 'resume-after-recovery'
      }
      const resume = async (params = resumeRequest, caller = client) =>
        (await caller.call<{ receipt: PipelineV2Receipt }>('pipeline.v2.resume', params)).result
      const offer = server.createPairingOffer({
        address: '127.0.0.1',
        scope: 'runtime',
        name: 'Mixed workflow fixture'
      })
      if (!offer.available) {
        throw new Error('WebSocket pairing unavailable')
      }
      const paired = new RuntimeClient(root, 3000, offer.pairingUrl, null)
      await expect(resume(resumeRequest, paired)).rejects.toThrow('permission_denied')
      await expect(resume({ ...resumeRequest, projectId: 'wrong-project' })).rejects.toThrow(
        'pipeline_workspace_instance_changed'
      )
      await expect(
        resume({ ...resumeRequest, expectedInstanceId: 'wrong-instance' })
      ).rejects.toThrow('pipeline_workspace_instance_changed')
      await expect(
        resume({ ...resumeRequest, expectedRuntimeId: 'wrong-runtime' })
      ).rejects.toThrow('pipeline_runtime_identity_changed')
      await expect(
        resume({ ...resumeRequest, expectedRevision: paused.revision - 1 })
      ).rejects.toThrow('pipeline_revision_conflict')
      const pinned = store.templatesV3.engineRun(runId)!
      const engineRun = vi.spyOn(store.templatesV3, 'engineRun')
      engineRun.mockReturnValueOnce(undefined)
      await expect(resume()).rejects.toMatchObject({ code: 'invalid_argument' })
      engineRun.mockReturnValueOnce({
        ...pinned,
        data: { ...readWorkflowEngineBinding(pinned.data), digest: '0'.repeat(64) }
      })
      await expect(resume()).rejects.toThrow('pipeline_definition_digest_mismatch')
      const resumed = await resume()
      expect(resumed).toMatchObject({
        run: { state: 'running', stageId: 'write', revision: paused.revision + 1 },
        receipt: {
          kind: 'resume',
          inputRevision: paused.revision,
          acceptedRevision: paused.revision + 1
        }
      })
      engineRun.mockReturnValue(undefined)
      try {
        expect(await resume()).toEqual(resumed)
      } finally {
        engineRun.mockRestore()
      }
      await controller().advance(runId)
      const held = store.getV2(runId)
      expect(held.state).toBe('reconciliation_required')
      await expect(
        resume({ ...resumeRequest, expectedRevision: held.revision, requestId: 'resume-unknown' })
      ).rejects.toThrow('pipeline_contract_unsupported operation.nativeControl@1')
      const effectId = workflowEffectId(held.activeInvocationId!)
      const effect = store.operationsV3.read(effectId)
      expect(writes, JSON.stringify({ reason: held.reason, execution: effect?.execution })).toBe(1)
      expect(effect).toMatchObject({
        identity: {
          request: {
            inputs: reportOutput,
            targetPin: {
              slot: { key: 'r2', workspaceInstanceId: worktree.instanceId },
              expected: { kind: 'absent' }
            }
          }
        },
        effect: { state: 'unknown' }
      })
      store.close()
      store = new PipelineStore(file)
      await restorePipelineV2(
        store,
        { ...ports, workflowOperation: workflowOperationDispatch(operations()) },
        controller()
      )
      const completed = store.getV2(runId)
      expect(completed.state, completed.reason).toBe('completed')
      expect(await resume()).toMatchObject({
        run: { state: 'completed', revision: completed.revision },
        receipt: resumed.receipt
      })
      expect(completed.invocations.map(({ stageId, state }) => [stageId, state])).toEqual([
        ['score', 'settled'],
        ['write', 'settled']
      ])
      expect(await statusWorkflowOperation(operations(), projectId, runId)).toMatchObject({
        state: 'completed',
        outputs: reportOutput,
        operations: [
          {
            effectId,
            effect: 'applied',
            disposition: 'accepted',
            acceptanceReceiptId: expect.any(String)
          }
        ]
      })
      const proof = store.operationsV3.read(effectId)
      expect(proof?.acceptance?.postconditions).toMatchObject({
        outputMatchesInput: true,
        ownedReportReadback: true
      })
      const decisionsDb = new Database(file, { readonly: true })
      try {
        const decision = new PipelineDecisionJournal(decisionsDb).read({
          hostId: 'local',
          workspaceInstanceId: worktree.instanceId,
          runId,
          runRevision: held.revision
        })
        expect(decision).toMatchObject({
          inputs: {
            boundInputDigest: digestPipelineJson(reportOutput),
            bindings: [
              {
                key: 'reportId',
                origin: 'source',
                sourceVisit: {
                  candidateId: pendingDecision!.candidateId,
                  invocationId: invocation.id
                }
              },
              {
                key: 'text',
                origin: 'source',
                sourceVisit: {
                  candidateId: pendingDecision!.candidateId,
                  invocationId: invocation.id
                }
              }
            ]
          },
          decision: { kind: 'terminal', edgeId: 'done', end: 'completed' }
        })
      } finally {
        decisionsDb.close()
      }
      expect(await accept()).toEqual(receipt)
      const replay = () => {
        throw new Error('Replayed admission probed a new executor')
      }
      expect(
        await startWorkflowModel(environment(), replay, start, worktree, readHostConfig)
      ).toMatchObject({ runId, revision: completed.revision })
      await expect(
        startWorkflowModel(
          environment(),
          replay,
          { ...start, jsonText: '{"count":8}' },
          worktree,
          readHostConfig
        )
      ).rejects.toThrow('pipeline_request_conflict')
      await controller().advance(runId)
      expect(writes).toBe(1)
    } else {
      expect(await statusNativeWorkflow(environment(), projectId, runId)).toMatchObject({
        state: 'completed',
        outputs: { score: 7 },
        modelResult: {
          requestMessageId,
          turnItemId: 'root-turn',
          responseItemId: 'root-output',
          outputDigest: scoreDigest
        }
      })
    }
    expect(sends).toBe(1)
    expect(
      reopened
        .getAttemptObservationFacts(invocation.dispatchId!)
        .filter(({ facet }) => facet === 'worker_report')
    ).toHaveLength(1)
  } finally {
    vi.unstubAllEnvs()
    setStructuredAgentSessionHost(null)
    await server?.stop()
    store.close()
    rpc.cleanup()
    await rm(root, { recursive: true, force: true })
  }
}

it('recovers one pinned native model result and exports it only through the source-bound owner gate', () =>
  proveNativeWorkflow(false))
it.skipIf(process.platform === 'win32')(
  'replays one mixed Run with an accepted model binding and one recovered fixture write',
  () => proveNativeWorkflow(true)
)
