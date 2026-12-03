import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { expect, it, vi } from 'vitest'
import { runScheduledOccurrence } from '../../../automations/automation-trigger-runs'
import { runScheduledPipeline } from '../../../automations/pipeline-automation-admission'
import type { Store } from '../../../persistence/loading-store/store'
import {
  createAutomation,
  listAutomations
} from '../../../persistence/scheduling-automations/automation-definition-operations'
import {
  createAutomationRun,
  updateAutomationRun
} from '../../../persistence/scheduling-automations/automation-run-operations'
import {
  automationCapturedHostIssue,
  automationOwnerPrecondition
} from '../../../persistence/scheduling-automations/automation-owner-projection'
import {
  advanceAutomationNextRun,
  getLatestAutomationOccurrence
} from '../../../persistence/scheduling-automations/automation-schedule-operations'
import type {
  Automation,
  AutomationCreateInput
} from '../../../../shared/automations/automation-definition'
import type { PersistedState } from '../../../../shared/orca-profiles/persisted-state-types'
import { getProjectHostSetupForRepo } from '../../../../shared/project/host-setup/project-host-setup-lookup'
import { PipelineTriggerResult } from '../../../../shared/pipelines/pipeline-trigger-contract'
import { PipelineTriggerBindResult } from '../../../../shared/rpc-contract/pipeline-trigger-params'
import { decodeWorkflowDraft } from '../../../../shared/pipelines/v3/workflow-compiler'
import {
  PIPELINE_JSON_CODEC,
  encodePipelineJson
} from '../../../../shared/pipelines/v3/canonical-json'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { RpcDispatcher } from '../../rpc/dispatcher'
import { PIPELINE_TRIGGER_RPC_METHODS } from '../../rpc/methods/pipelines/pipeline-trigger-methods'
import { PipelineStore } from '../pipeline-store'
import { pipelineCommit, pipelineSourceRevision } from '../pipeline-evidence'
import type { RuntimeManagedWorktreeCreateArgs } from '../../workspaces/creation/runtime-managed-worktree-create-types'

import {
  WORKFLOW_COMMAND_PROFILE,
  WORKFLOW_COMPOSITION_PROFILE
} from '../../../../shared/pipelines/v3/workflow-command-profile'
import { createWorkflowOperationEnvironment } from './workflow-operation-environment'
import { supportsWorkspaceCommandHost } from './workflow-command-process'
import { workflowEffectId } from './workflow-operation-identity'
import { workflowOperationDispatch } from './workflow-operation-runtime'

const empty = { type: 'object', properties: {}, required: [], additionalProperties: false }
const runSchema = {
  ...empty,
  properties: { count: { type: 'integer', minimum: 1 }, mode: { enum: ['quick', 'full'] } },
  required: ['count']
}
const stageSchema = { ...runSchema, required: ['count', 'mode'] }
const bindings = {
  count: { from: 'runInput', key: 'count' },
  mode: { from: 'runInput', key: 'mode', default: 'quick' }
}
const projectId = 'fixture-project'
function commandDraft(definition: unknown) {
  return decodeWorkflowDraft(
    encodePipelineJson({
      projectId,
      draftId: 'verify-draft',
      draftRevision: 7,
      releaseId: 'verify',
      compilerProfile: WORKFLOW_COMMAND_PROFILE.id,
      commands: { test: { kind: 'inline', definition } },
      operations: {},
      plan: {
        $defs: {},
        inputSchema: runSchema,
        outputSchema: stageSchema,
        outputs: Object.fromEntries(
          ['count', 'mode'].map((key) => [
            key,
            { from: 'acceptedStage', stageId: 'test', visit: 'causalLatest', key }
          ])
        ),
        workspaceIsolation: 'reuseRunWorkspace',
        completionPolicy: 'workflow_complete',
        entryStageId: 'test',
        maxVisits: 1,
        stages: [
          {
            id: 'test',
            kind: 'operation',
            maxVisits: 1,
            target: { namespace: 'workspace', selector: 'runWorkspace' },
            inputs: bindings,
            inputSchema: stageSchema,
            outputSchema: stageSchema,
            acceptance: { ownerGate: false },
            recovery: { unknown: 'reconcile', interrupted: 'ownerRetry' },
            edges: [{ id: 'done', on: 'accepted', to: { end: 'completed' } }]
          }
        ]
      }
    })
  )
}

it.skipIf(!supportsWorkspaceCommandHost())(
  'admits a typed trigger once per manual request or scheduler occurrence across reconnect',
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-workflow-trigger-v3-'))
    const file = join(root, 'pipelines.sqlite')
    const repo = {
      id: projectId,
      path: join(root, 'repo'),
      displayName: 'Fixture',
      addedAt: 1,
      badgeColor: ''
    }
    const git = async (...args: string[]) => {
      const result = await runProcess({ program: 'git', cwd: repo.path, args })
      expect(result.code, result.stderr).toBe(0)
    }
    const createWorktree = async (request: RuntimeManagedWorktreeCreateArgs) => {
      request.assertResolvedCreate?.(request)
      if (!request.baseBranch || request.setupDecision !== 'skip' || !request.suppressDefaultTabs) {
        throw new Error('The trigger must pin a commit and skip setup')
      }
      const path = join(root, request.name)
      await git('worktree', 'add', '--quiet', '-b', request.name, path, request.baseBranch)
      const worktree = {
        id: request.name,
        instanceId: request.name,
        branch: `refs/heads/${request.name}`,
        repoId: repo.id,
        path,
        hostId: 'local',
        isArchived: false
      }
      worktrees.set(worktree.id, worktree)
      return { worktree }
    }
    const worktrees = new Map<string, Awaited<ReturnType<typeof createWorktree>>['worktree']>()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Only the disposable automation collections and repo are used.
    const state = {
      repos: [repo],
      automations: [],
      automationRuns: [],
      projectHostSetups: [getProjectHostSetupForRepo([], repo)]
    } as unknown as PersistedState
    const flush = () => {}
    const rows = {
      getRepos: () => state.repos,
      getRepo: () => repo,
      listAutomations: () => listAutomations(state),
      listAutomationRuns: () => state.automationRuns,
      automationOwnerPrecondition: (id: string) =>
        automationOwnerPrecondition(state, 'desktop', id),
      automationCapturedHostIssue: (automation: Automation) =>
        automationCapturedHostIssue(state, 'desktop', automation),
      getProjectHostSetups: () => state.projectHostSetups ?? [],
      getAutomationScheduleSpreadMs: () => 0,
      getLatestAutomationOccurrence: (automation: Automation, now: number) =>
        getLatestAutomationOccurrence(automation, 'desktop', now)
    }
    const unexpected = () => {
      throw new Error('The trigger went through ordinary Automation dispatch')
    }
    const history = {
      state,
      flush,
      recordManualRun: unexpected,
      getWorkspaceDisplayName: () => null
    }
    let store = new PipelineStore(file)
    let runtimeId = 'fixture-runtime'
    const service = {
      get store() {
        return store
      },
      get workflowOperationsV3() {
        return createWorkflowOperationEnvironment(runtime, runtime.pipelineRuntime)
      },
      wake: () => {},
      assertWorkspace: async (workspace: { id: string; path: string; instanceId: string }) => {
        const found = worktrees.get(workspace.id)
        if (found?.instanceId !== workspace.instanceId || found.path !== workspace.path) {
          throw new Error('pipeline_workspace_instance_changed')
        }
      },
      v2Ports: { sourceRevision: pipelineSourceRevision }
    }
    const host = {
      showManagedWorktree: async (selector: string) => worktrees.get(selector.slice(3)),
      getRuntimeId: () => runtimeId,
      requireStore: () => rows,
      automationOwnerPrecondition: rows.automationOwnerPrecondition,
      pipelineRuntime: service,
      createManagedWorktree: createWorktree,
      createAutomation: async (input: AutomationCreateInput) =>
        createAutomation(
          { state, flush, storageAuthority: 'desktop', recordCreated: flush },
          {
            ...input,
            projectId: repo.id
          }
        )
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Methods in this fixture only use the ports implemented above.
    const runtime = host as unknown as OrcaRuntimeService
    const dispatcher = () => new RpcDispatcher({ runtime, methods: PIPELINE_TRIGGER_RPC_METHODS })
    let rpc = dispatcher()
    const call = (method: 'run' | 'bind', params: unknown) =>
      rpc.dispatch({
        id: 'trigger',
        authToken: 'fixture',
        method: `pipeline.v3.trigger.${method}`,
        params
      })
    try {
      await mkdir(repo.path)
      await git('init', '--quiet')
      const script = 'trigger.cjs'
      const marker = join(root, 'executions')
      const body = `const fs = require('node:fs')
fs.appendFileSync(process.argv[2], process.cwd() + '\\n')
const input = JSON.parse(fs.readFileSync(0, 'utf8'))
process.stdout.write(JSON.stringify(input))
`
      const hash = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex')
      await writeFile(join(repo.path, script), body)
      await git('add', script)
      await git(
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=fixture@example.test',
        'commit',
        '--quiet',
        '-m',
        'Start'
      )
      const program = await realpath(process.execPath)
      const draft = commandDraft({
        program: { path: program, sha256: hash(await readFile(program)) },
        script: { path: script, sha256: hash(body) },
        argv: [marker],
        cwd: '.',
        timeoutMs: 10000,
        input: 'stdin-json',
        result: { kind: 'json', maxBytes: 4096 }
      })
      store.templatesV3.saveDraft({
        projectId: repo.id,
        expectedRevision: 0,
        requestId: 'save',
        jsonText: encodePipelineJson(draft)
      })
      const { previewId, receipt } = store.templatesV3.preview({
        projectId: repo.id,
        draftId: draft.draftId,
        expectedRevision: draft.draftRevision
      })
      const request = {
        requestId: 'manual',
        expectedRuntimeId: runtimeId,
        definition: { ...receipt.key, digest: receipt.compiledDigest },
        inputs: { codec: PIPELINE_JSON_CODEC, jsonText: '{ "mode": "full", "count": 2 }' }
      }
      const manual = async (patch: Partial<typeof request>) => {
        const result = await call('run', { ...request, ...patch })
        return result.ok ? PipelineTriggerResult.parse(result.result) : result.error.message
      }
      expect(await manual({ requestId: 'unpublished' })).toEqual({
        status: 'refused',
        code: 'definition_unavailable'
      })
      expect(worktrees.size).toBe(0)
      store.templatesV3.publish({ projectId: repo.id, requestId: 'publish', previewId })
      expect(
        await manual({
          requestId: 'wrong-digest',
          definition: { ...request.definition, digest: 'b'.repeat(64) }
        })
      ).toEqual({
        status: 'refused',
        code: 'definition_unavailable'
      })
      expect(
        await manual({
          requestId: 'duplicate-key',
          inputs: { ...request.inputs, jsonText: '{"count":1,"count":2}' }
        })
      ).toEqual({
        status: 'refused',
        code: 'invalid_inputs'
      })
      expect(
        await manual({
          requestId: 'wrong-type',
          inputs: { ...request.inputs, jsonText: '{"count":"2"}' }
        })
      ).toEqual({
        status: 'refused',
        code: 'invalid_inputs'
      })
      const unsupported = {
        ...draft,
        draftId: 'composition-draft',
        releaseId: 'composition',
        compilerProfile: WORKFLOW_COMPOSITION_PROFILE.id
      }
      store.templatesV3.saveDraft({
        projectId: repo.id,
        expectedRevision: 0,
        requestId: 'save-unsupported',
        jsonText: encodePipelineJson(unsupported)
      })
      const unsupportedPreview = store.templatesV3.preview({
        projectId: repo.id,
        draftId: unsupported.draftId,
        expectedRevision: unsupported.draftRevision
      })
      store.templatesV3.publish({
        projectId: repo.id,
        requestId: 'publish-unsupported',
        previewId: unsupportedPreview.previewId
      })
      expect(
        await manual({
          requestId: 'unsupported-lane',
          definition: {
            ...unsupportedPreview.receipt.key,
            digest: unsupportedPreview.receipt.compiledDigest
          }
        })
      ).toEqual({ status: 'refused', code: 'unsupported_workflow' })
      expect(worktrees.size).toBe(0)
      await expect(readFile(marker)).rejects.toHaveProperty('code', 'ENOENT')

      vi.spyOn(store.triggerAdmissions, 'settle').mockImplementationOnce(() => {
        throw new Error('fixture lost before settlement')
      })
      expect(await manual({})).toBe('fixture lost before settlement')
      const [committed] = store.listV2()
      expect(committed?.id).toMatch(/^v3-operation:[a-f0-9]{48}$/)
      expect(committed.baseCommit).toBe(await pipelineCommit(repo.path))
      expect(worktrees.size).toBe(1)
      store.close()
      store = new PipelineStore(file)
      runtimeId = 'fixture-reconnected'
      rpc = dispatcher()
      const retry = {
        expectedRuntimeId: runtimeId,
        inputs: { ...request.inputs, jsonText: '{"count":2,"mode":"full"}' }
      }
      const admitted = { status: 'admitted', runId: committed.id }
      expect(await manual({})).toEqual({ status: 'refused', code: 'unsupported_host' })
      expect(await manual(retry)).toEqual(admitted)
      expect(await manual(retry)).toEqual(admitted)
      const original = worktrees.get(committed.workspace.id)!
      worktrees.set(original.id, { ...original, instanceId: 'replaced-instance' })
      expect(await manual(retry)).toEqual({
        status: 'reconciliation_required',
        runId: committed.id
      })
      worktrees.set(original.id, original)
      expect(
        await manual({ ...retry, inputs: { ...request.inputs, jsonText: '{"count":3}' } })
      ).toEqual({ status: 'refused', code: 'request_conflict' })

      const bound = await call('bind', {
        ...request,
        ...retry,
        requestId: 'schedule-bind',
        name: 'Typed Command',
        source: {
          kind: 'schedule',
          rrule: 'FREQ=DAILY;BYHOUR=12;BYMINUTE=0',
          dtstart: Date.UTC(2026, 0, 1, 12),
          timezone: 'UTC'
        }
      })
      expect(bound.ok && PipelineTriggerBindResult.parse(bound.result)).toMatchObject({
        status: 'bound'
      })
      const [automation] = rows.listAutomations()
      const scheduledFor = automation.nextRunAt
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The fixture supplies the scheduled repo and the owner precondition.
      const scheduledStore = rows as unknown as Store
      const admit = (entry: typeof automation, time: number) =>
        runScheduledPipeline(runtime, scheduledStore, entry, time, () => true)
      await runScheduledOccurrence(
        {
          store: rows,
          runs: {
            createRun: async (entry, time) => createAutomationRun(history, entry, time),
            updateRun: async (update) => updateAutomationRun(history, update),
            advanceNextRun: async (id, now) =>
              advanceAutomationNextRun(state, flush, id, 'desktop', now),
            commitRun: unexpected,
            foldEvent: unexpected,
            repeatSkip: unexpected
          },
          wakeGateDelayMs: 0,
          inLane: async (_id, run) => run(),
          resolveTarget: unexpected,
          describeRefusal: unexpected,
          dispatch: unexpected,
          launch: unexpected,
          once: null,
          admitScheduledPipeline: admit
        },
        automation,
        scheduledFor
      )
      const [occurrence] = rows.listAutomationRuns()
      expect(occurrence).toMatchObject({
        status: 'completed',
        pipelineRunId: expect.stringMatching(/^v3-operation:/)
      })
      const [current] = rows.listAutomations()
      expect(await admit(current, scheduledFor)).toEqual({
        status: 'admitted',
        runId: occurrence.pipelineRunId
      })
      state.automations = [{ ...current, enabled: false }]
      expect(await admit(current, scheduledFor)).toEqual({
        status: 'refused',
        code: 'grant_denied'
      })
      expect(occurrence.pipelineRunId).not.toBe(committed.id)
      expect(worktrees.size).toBe(2)
      expect(store.listV2()).toHaveLength(2)
      const operations = service.workflowOperationsV3
      for (const candidate of store.listV2()) {
        await workflowOperationDispatch(operations)(candidate, 'advance')
        const completed = store.getV2(candidate.id)
        expect(completed.state, completed.reason).toBe('completed')
        const invocation = completed.invocations[0]
        const effect = store.operationsV3.read(workflowEffectId(invocation.id))
        expect(effect?.acceptance?.output).toEqual({ count: 2, mode: 'full' })
      }
      expect(await manual(retry)).toEqual(admitted)
      expect((await readFile(marker, 'utf8')).trim().split('\n')).toHaveLength(2)
    } finally {
      store.close()
      await rm(root, { recursive: true, force: true })
    }
  }
)
