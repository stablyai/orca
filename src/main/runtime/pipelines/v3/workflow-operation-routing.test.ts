import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { expect, test, vi } from 'vitest'
import {
  digestPipelineJson,
  encodePipelineJson
} from '../../../../shared/pipelines/v3/canonical-json'
import type { DataSchema } from '../../../../shared/pipelines/v3/data-schema'
import type { WorkflowDraft } from '../../../../shared/pipelines/v3/workflow-contract'
import { PIPELINE_OPERATION_METHOD } from '../../../../shared/rpc-contract/pipeline-v3-operation-params'
import Database from '../../../sqlite/sync-database'
import { inProcessWorker } from '../../../worker-threads/in-process-worker.test-fixture'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { RpcDispatcher } from '../../rpc/dispatcher'
import { PIPELINE_METHODS } from '../../rpc/methods/pipelines/pipelines'
import { PipelineController } from '../pipeline-controller'
import { pipelineSourceRevision } from '../pipeline-evidence'
import { PipelineStoreWorkerClient } from '../pipeline-store-worker-client'
import { handlePipelineStoreRequest } from '../pipeline-store-worker-entry'
import { PipelineDecisionJournal } from './pipeline-decision-journal'
import type { WorkflowOperationReconcileRequest } from './pipeline-operation-contract'
import { PipelineResourceService } from './pipeline-resource-service'
import { startWorkflowOperation } from './workflow-operation-admission'
import { workflowEffectId } from './workflow-operation-decision'
import { workflowOperationHost } from './workflow-operation-host'
import { workflowOperationReconcileRequestId } from './workflow-operation-reconcile-history'
import {
  workflowOperationDispatch,
  type WorkflowOperationEnvironment
} from './workflow-operation-runtime'
import type { WorkflowOperationSettlement } from './workflow-operation-store'

const projectId = 'report-fixture'
const reportId = { enum: ['r1', 'r2', 'r3'] }
const report = {
  type: 'object',
  properties: { reportId },
  required: ['reportId'],
  additionalProperties: false
} satisfies DataSchema
const write = {
  ...report,
  properties: { reportId, text: { type: 'string' as const, minLength: 1, maxLength: 128 } },
  required: ['reportId', 'text']
}

test.skipIf(process.platform === 'win32')(
  'replays the exact scoped reconciliation reply across restart and routes only confirmed output',
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-operation-route-'))
    const file = join(root, 'pipelines.sqlite')
    const repository = join(root, 'repo')
    const config = encodePipelineJson({
      interpreter: {
        path: process.execPath,
        installationId: 'test-node',
        sha256: createHash('sha256')
          .update(await readFile(process.execPath))
          .digest('hex')
      },
      projects: { [projectId]: ['fixture.report.write', 'fixture.report.read'] }
    })
    vi.stubEnv('ORCA_PIPELINE_FIXTURE_CONFIG', config)
    const transport = inProcessWorker(handlePipelineStoreRequest)
    const openStore = () => new PipelineStoreWorkerClient(file, () => {}, transport.factory).store
    let store = openStore()
    try {
      await mkdir(repository)
      const git = async (...args: string[]) => {
        const outcome = await runProcess({ program: 'git', args, cwd: repository })
        expect(outcome.code).toBe(0)
      }
      await git('init', '--quiet')
      await writeFile(join(repository, 'source.txt'), 'admitted source\n')
      await git('add', 'source.txt')
      await git(
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=fixture@example.test',
        'commit',
        '--quiet',
        '-m',
        'Fixture'
      )
      const worktree = async (name: string) => {
        const path = join(root, name)
        await git('worktree', 'add', '--quiet', '--detach', path)
        return {
          id: name,
          instanceId: `${name}-instance`,
          repoId: projectId,
          isArchived: false,
          hostId: 'local' as const,
          path
        }
      }
      const manifest = (kind: 'write' | 'read') =>
        workflowOperationHost(config).snapshot.body.manifests.find(
          ({ id }) => id === `fixture.${kind}-report`
        )!
      const stage = {
        kind: 'operation' as const,
        maxVisits: 1,
        inputs: { reportId: { from: 'runInput' as const, key: 'reportId' } },
        inputSchema: report,
        outputSchema: report,
        acceptance: { ownerGate: false },
        recovery: { unknown: 'reconcile' as const, interrupted: 'ownerRetry' as const },
        target: { namespace: 'fixture.report', selector: 'runWorkspace' as const }
      }
      const draft: WorkflowDraft = {
        projectId,
        draftId: 'conditional-report',
        draftRevision: 1,
        releaseId: 'conditional-report',
        compilerProfile: 'native-workflow-operations-conditions@1',
        operations: { write: manifest('write'), read: manifest('read') },
        plan: {
          $defs: {},
          workspaceIsolation: 'reuseRunWorkspace',
          completionPolicy: 'workflow_complete',
          entryStageId: 'write',
          maxVisits: 2,
          inputSchema: write,
          outputSchema: report,
          outputs: {
            reportId: {
              from: 'acceptedStage',
              stageId: 'write',
              visit: 'causalLatest',
              key: 'reportId'
            }
          },
          stages: [
            {
              ...stage,
              id: 'write',
              inputSchema: write,
              inputs: { ...stage.inputs, text: { from: 'runInput', key: 'text' } },
              edges: [
                {
                  id: 'read-r1',
                  on: 'accepted',
                  when: { op: 'eq', key: 'reportId', value: 'r1' },
                  to: { stageId: 'read' }
                },
                { id: 'skip-read', on: 'accepted', to: { end: 'completed' } }
              ]
            },
            {
              ...stage,
              id: 'read',
              edges: [{ id: 'done', on: 'accepted', to: { end: 'completed' } }]
            }
          ]
        }
      }
      async function publish(document: WorkflowDraft) {
        const { draftId, draftRevision } = document
        await store.templatesV3.saveDraft({
          projectId,
          expectedRevision: 0,
          requestId: `save:${draftId}`,
          jsonText: encodePipelineJson(document)
        })
        const { previewId, receipt } = await store.templatesV3.preview({
          projectId,
          draftId,
          expectedRevision: draftRevision
        })
        await store.templatesV3.publish({ projectId, requestId: `publish:${draftId}`, previewId })
        return { key: receipt.key, digest: receipt.compiledDigest }
      }
      const pin = await publish(draft)
      let dropReply = true
      let reportReceiptAvailable = true
      let writes = 0
      let settlement: WorkflowOperationSettlement | undefined
      function host(workspace: Awaited<ReturnType<typeof worktree>>): WorkflowOperationEnvironment {
        return {
          store,
          templates: store.templatesV3,
          sourceRevision: pipelineSourceRevision,
          assertWorkspace: async (selected) => {
            expect(selected.instanceId).toBe(workspace.instanceId)
          },
          wake: () => {},
          readHostConfig: () => config,
          resources: new PipelineResourceService(store.resourcesV3, async (id) =>
            id === workspace.id ? { ...workspace, kind: 'git', projectId } : undefined
          ),
          reports: {
            receipt: async (...args) =>
              reportReceiptAvailable ? store.resourcesV3.reports.receipt(...args) : undefined,
            observe: async (...args) => store.resourcesV3.reports.observe(...args)
          },
          operations: store.operationsV3,
          lookupClaim: async (...args) => store.workflowOperationClaim(...args),
          settle: async (input) => {
            settlement = input
            return store.settleWorkflowOperation(input)
          },
          writeReport: async (input) => {
            writes++
            const result = await store.writeWorkflowOperationReport(input)
            if (dropReply) {
              throw new Error('fixture_reply_lost')
            }
            return result
          }
        }
      }
      function operationRpc(workspace: Awaited<ReturnType<typeof worktree>>) {
        const unexpected = async () => {
          throw new Error('Unexpected legacy executor')
        }
        const controller = new PipelineController(store, {
          start: unexpected,
          settled: unexpected,
          checks: unexpected,
          reviewCommit: unexpected,
          sourceRevision: pipelineSourceRevision
        })
        const runtime = {
          getRuntimeId: () => 'operation-fixture',
          requireStore: () => ({
            getRepo: (id: string) => ({ id, path: repository, kind: 'git' })
          }),
          pipelineRuntime: { store, controller, workflowOperationsV3: host(workspace) }
        }
        const rpc = new RpcDispatcher({
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The fixture supplies the runtime ports used by this RPC.
          runtime: runtime as unknown as OrcaRuntimeService,
          methods: PIPELINE_METHODS
        })
        return (params: WorkflowOperationReconcileRequest) =>
          rpc.dispatch({
            id: 'operation-rpc',
            authToken: 'fixture',
            method: PIPELINE_OPERATION_METHOD.reconcile,
            params
          })
      }
      function decision(input: WorkflowOperationSettlement) {
        const db = new Database(file, { readonly: true })
        try {
          return new PipelineDecisionJournal(db).read({
            hostId: 'local',
            workspaceInstanceId: input.workspaceInstanceId,
            runId: input.runId,
            runRevision: input.expectedRunRevision
          })
        } finally {
          db.close()
        }
      }
      const workspace = await worktree('match')
      const start = { pin, requestId: 'match', jsonText: '{"reportId":"r1","text":"report"}' }
      const { runId } = await startWorkflowOperation(host(workspace), start, workspace)
      await workflowOperationDispatch(host(workspace))(await store.getV2(runId), 'advance')
      expect(decision(settlement!)?.decision).toEqual({
        kind: 'hold',
        edgeId: null,
        reason: 'unknown'
      })
      const heldWrite = await store.getV2(runId)
      expect(heldWrite.visits.map(({ stageId }) => stageId)).toEqual(['write'])
      expect(writes).toBe(1)

      await store.close()
      store = openStore()
      dropReply = false
      reportReceiptAvailable = false
      const invocationId = heldWrite.activeInvocationId!
      const effectId = workflowEffectId(invocationId)
      const request = {
        hostId: 'local',
        workspaceInstanceId: workspace.instanceId,
        projectId,
        runId,
        invocationId,
        effectId,
        expectedRunRevision: heldWrite.revision,
        requestId: 'inconclusive'
      }
      const reconcile = operationRpc(workspace)
      const inconclusive = await reconcile(request)
      expect(inconclusive).toMatchObject({
        ok: true,
        result: { receipt: { disposition: 'transport_failure', effect: { state: 'unknown' } } }
      })
      expect(await store.getV2(runId)).toEqual(heldWrite)

      reportReceiptAvailable = true
      const settleRequest = { ...request, requestId: 'settle' }
      transport.controls.crashesOn = ({ op }) => op === 'recordReconcileReply'
      try {
        expect(await reconcile(settleRequest)).toMatchObject({
          ok: false,
          error: { message: 'pipeline_store_outcome_unknown' }
        })
      } finally {
        transport.controls.crashesOn = () => false
      }
      await store.close()
      store = openStore()
      expect(await store.operationsV3.reconcileReply(settleRequest)).toMatchObject({
        disposition: 'accepted',
        effect: { state: 'applied' }
      })
      const accepted = await operationRpc(workspace)(settleRequest)
      expect(accepted).toMatchObject({
        ok: true,
        result: { receipt: { disposition: 'accepted', effect: { state: 'applied' } } }
      })
      const chosen = {
        runId,
        expectedRunRevision: heldWrite.revision,
        workspaceInstanceId: workspace.instanceId,
        invocationId,
        effectRevision: (await store.operationsV3.read(effectId))!.revision,
        requestId: workflowOperationReconcileRequestId(settleRequest)
      }
      const recorded = decision(chosen)
      expect(recorded).toMatchObject({
        conditionEvaluator: 'typed-conditions@1',
        subject: { definitionDigest: pin.digest },
        fact: {
          state: 'accepted',
          output: {
            outputDigest: digestPipelineJson({ reportId: 'r1' }),
            evidence: { kind: 'operation' }
          }
        },
        tested: [{ edgeId: 'read-r1', disposition: 'matched' }],
        decision: { kind: 'next', edgeId: 'read-r1', stageId: 'read' }
      })
      await workflowOperationDispatch(host(workspace))(await store.getV2(runId), 'advance')
      await store.close()
      store = openStore()
      const completed = await store.getV2(runId)
      expect(completed.state).toBe('completed')
      expect(completed.invocations.map(({ stageId }) => stageId)).toEqual(['write', 'read'])
      const replay = operationRpc(workspace)
      expect(await replay(request)).toEqual(inconclusive)
      expect(await replay(settleRequest)).toEqual(accepted)
      expect(await replay({ ...request, expectedRunRevision: completed.revision })).toMatchObject({
        ok: false,
        error: { message: 'pipeline_request_conflict' }
      })
      expect(await replay({ ...request, workspaceInstanceId: 'elsewhere' })).toMatchObject({
        ok: false,
        error: { message: 'pipeline_not_found' }
      })
      expect(await replay({ ...request, projectId: 'other-project' })).toMatchObject({
        ok: false,
        error: { message: 'pipeline_not_found' }
      })
      expect(await store.settleWorkflowOperation(chosen)).toEqual(completed)
      expect(decision(chosen)).toEqual(recorded)
      expect(await startWorkflowOperation(host(workspace), start, workspace)).toMatchObject({
        runId,
        revision: completed.revision,
        state: 'completed'
      })
      expect(writes).toBe(1)

      const skip = await worktree('skip')
      const skipped = await startWorkflowOperation(
        host(skip),
        {
          pin,
          requestId: 'skip',
          jsonText: '{"reportId":"r2","text":"report"}'
        },
        skip
      )
      await workflowOperationDispatch(host(skip))(await store.getV2(skipped.runId), 'advance')
      expect(decision(settlement!)?.decision).toEqual({
        kind: 'terminal',
        edgeId: 'skip-read',
        end: 'completed'
      })
      expect((await store.getV2(skipped.runId)).invocations.map(({ stageId }) => stageId)).toEqual([
        'write'
      ])

      const missing = await worktree('missing')
      const missingDraft = structuredClone(draft)
      missingDraft.draftId = missingDraft.releaseId = 'missing-operand'
      const entry = missingDraft.plan.stages[0]
      entry.outputSchema = {
        ...report,
        properties: { ...report.properties, optionalId: { type: 'string' } }
      }
      entry.edges[0].when = { op: 'eq', key: 'optionalId', value: 'r1' }
      const held = await startWorkflowOperation(
        host(missing),
        {
          pin: await publish(missingDraft),
          requestId: 'missing',
          jsonText: start.jsonText
        },
        missing
      )
      const dispatchMissing = workflowOperationDispatch(host(missing))
      await dispatchMissing(await store.getV2(held.runId), 'advance')
      expect(decision(settlement!)?.decision).toEqual({
        kind: 'hold',
        edgeId: 'read-r1',
        reason: 'missing'
      })
      const heldRun = await store.getV2(held.runId)
      expect(heldRun.state).toBe('reconciliation_required')
      await dispatchMissing(heldRun, 'restore')
      expect(await store.getV2(held.runId)).toEqual(heldRun)

      const stale = await worktree('source-fence')
      const staleHost = host(stale)
      const { runId: staleRunId } = await startWorkflowOperation(
        staleHost,
        { ...start, requestId: 'source-fence' },
        stale
      )
      const writesBefore = writes
      const update = staleHost.operations.update.bind(staleHost.operations)
      const applying = vi
        .spyOn(staleHost.operations, 'update')
        .mockImplementation(async (...args) => {
          const saved = await update(...args)
          if (args[1].phase === 'applying') {
            await writeFile(join(stale.path, 'source.txt'), 'changed before delivery\n')
          }
          return saved
        })
      const dispatchStale = workflowOperationDispatch(staleHost)
      try {
        await dispatchStale(await store.getV2(staleRunId), 'advance')
      } finally {
        applying.mockRestore()
      }
      const staleRun = await store.getV2(staleRunId)
      const receipt = (await store.operationsV3.read(
        workflowEffectId(staleRun.activeInvocationId!)
      ))!
      expect(receipt).toMatchObject({
        phase: 'settled',
        disposition: 'blocked',
        reason: 'invocation_stale',
        effect: { state: 'not_applied', observation: null },
        acceptance: null
      })
      expect(staleRun).toMatchObject({
        state: 'reconciliation_required',
        reason: 'invocation_stale'
      })
      expect(decision(settlement!)?.decision).toEqual({
        kind: 'hold',
        edgeId: null,
        reason: 'blocked'
      })
      const { targetPin } = receipt.identity.request
      if (targetPin.namespace !== 'fixture.report') {
        throw new Error('Fixture report target expected')
      }
      expect(await store.resourcesV3.reports.observe(targetPin)).toEqual({
        kind: 'absent'
      })
      await dispatchStale(staleRun, 'restore')
      expect(writes - writesBefore).toBe(0)
      expect(await store.getV2(staleRunId)).toEqual(staleRun)
    } finally {
      await store.close()
      vi.unstubAllEnvs()
      await rm(root, { recursive: true, force: true })
    }
  }
)
