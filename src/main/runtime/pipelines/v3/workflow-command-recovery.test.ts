import { createHash, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { expect, it, vi } from 'vitest'
import type { AgentJournalSnapshot } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { createOrcaSessionId } from '../../../../shared/agent-session/identity/orca-session-address'
import { encodePipelineJson } from '../../../../shared/pipelines/v3/canonical-json'
import type { DataSchema } from '../../../../shared/pipelines/v3/data-schema'
import type { WorkflowDraft } from '../../../../shared/pipelines/v3/workflow-contract'
import type { WorkflowCommandDefinition } from '../../../../shared/pipelines/v3/workflow-command-definition'
import {
  WORKFLOW_COMMAND_PROFILE,
  WORKFLOW_COMPOSITION_PROFILE
} from '../../../../shared/pipelines/v3/workflow-command-profile'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { RpcDispatcher } from '../../rpc/dispatcher'
import { createOrchestrationRpcHarness } from '../../rpc/methods/orchestration/rpc-test-harness'
import { pipelineV3TemplateMethods } from '../../rpc/methods/pipelines/pipeline-v3-template-methods'
import { pipelineOperationMethods } from '../../rpc/methods/pipelines/pipeline-v3-operation-methods'
import { nativeWorkflowOperationRpcPort } from '../../rpc/methods/pipelines/pipeline-v3-native-operation'
import { PipelineController } from '../pipeline-controller'
import { PipelineStore } from '../pipeline-store'
import { pipelineSourceRevision } from '../pipeline-evidence'
import { pipelineV2RuntimePorts } from '../v2/pipeline-v2-runtime'
import { restorePipelineV2 } from '../v2/pipeline-v2-recovery'
import {
  partialRuntimeStore,
  storeRepo,
  storeWorktreeMeta
} from '../testing/pipeline-runtime-store.test-fixture'
import {
  readScriptedWorkflowSnapshot,
  startScriptedWorkflowDispatch
} from '../testing/pipeline-native-response.test-fixture'
import { PipelineResourceService } from './pipeline-resource-service'
import {
  type WorkflowOperationEnvironment,
  workflowOperationDispatch
} from './workflow-operation-runtime'
import { supportsWorkspaceCommandHost } from './workflow-command-process'
import { workflowEffectId } from './workflow-operation-decision'

const projectId = 'command-fixture'
const literal = 'one argument ; $HOME $(touch expanded) * "quoted"'
const empty = { type: 'object', additionalProperties: false } satisfies DataSchema
const argsSchema = {
  type: 'object',
  properties: { text: { type: 'string' } },
  required: ['text'],
  additionalProperties: false
} satisfies DataSchema
const jsonOutput = {
  type: 'object',
  properties: { text: { type: 'string' }, source: { type: 'string' }, argv1: { type: 'string' } },
  required: ['text', 'source', 'argv1'],
  additionalProperties: false
} satisfies DataSchema
const exitOutput = {
  type: 'object',
  properties: { exitCode: { type: 'integer' } },
  required: ['exitCode'],
  additionalProperties: false
} satisfies DataSchema
const artifactOutput = {
  type: 'object',
  properties: { path: { type: 'string' }, sha256: { type: 'string' }, bytes: { type: 'integer' } },
  required: ['path', 'sha256', 'bytes'],
  additionalProperties: false
} satisfies DataSchema
const stage = {
  maxVisits: 1,
  inputs: {},
  inputSchema: empty,
  outputSchema: empty,
  acceptance: { ownerGate: false },
  recovery: { unknown: 'reconcile', interrupted: 'ownerRetry' }
} as const

function fixtureDraft(
  id: string,
  command: NonNullable<WorkflowDraft['commands']>[string],
  outputSchema: DataSchema,
  withModel = false
): WorkflowDraft {
  const model = {
    ...stage,
    id: 'edit',
    kind: 'model',
    resultMode: 'completion',
    executor: { agent: 'codex', model: { kind: 'default' }, session: { kind: 'fresh' } },
    evidenceProtocol: 'pinned-chat@1',
    independent: false,
    prompt: 'Edit the tracked source and summarize your edit.',
    edges: [{ id: 'edited', on: 'accepted', to: { stageId: 'command' } }]
  } as const
  const bindsText =
    outputSchema !== exitOutput ||
    command.kind === 'published' ||
    command.definition.input === 'stdin-json'
  return {
    projectId,
    draftId: id,
    releaseId: id,
    draftRevision: 1,
    compilerProfile: WORKFLOW_COMMAND_PROFILE.id,
    commands: { command },
    operations: {},
    plan: {
      $defs: {},
      workspaceIsolation: 'reuseRunWorkspace',
      completionPolicy: 'workflow_complete',
      inputSchema: bindsText ? argsSchema : empty,
      outputSchema,
      outputs: Object.fromEntries(
        Object.keys('properties' in outputSchema ? (outputSchema.properties ?? {}) : {}).map(
          (key) => [key, { from: 'acceptedStage', stageId: 'command', visit: 'causalLatest', key }]
        )
      ),
      entryStageId: withModel ? model.id : 'command',
      maxVisits: withModel ? 2 : 1,
      stages: [
        ...(withModel ? [{ ...model, edges: [...model.edges] }] : []),
        {
          ...stage,
          id: 'command',
          kind: 'operation',
          target: { namespace: 'workspace', selector: 'runWorkspace' },
          inputs: bindsText ? { text: { from: 'runInput', key: 'text' } } : {},
          inputSchema: bindsText ? argsSchema : empty,
          outputSchema,
          edges: [
            ...(withModel
              ? [
                  {
                    id: 'command-verified',
                    on: 'accepted' as const,
                    when: { op: 'eq' as const, key: 'source', value: 'agent edit' },
                    to: { end: 'completed' as const }
                  },
                  { id: 'wrong-source', on: 'accepted' as const, to: { end: 'failed' as const } }
                ]
              : [
                  {
                    id: 'command-completed',
                    on: 'accepted' as const,
                    to: { end: 'completed' as const }
                  }
                ]),
            { id: 'command-failed', on: 'failed', to: { end: 'failed' } }
          ]
        }
      ]
    }
  }
}

const script = [
  'const fs = require("node:fs")',
  'fs.appendFileSync("launches", "once\\n")',
  'try {',
  'if ("ORCA_COMMAND_FIXTURE_SECRET" in process.env) throw new Error("inherited fixture secret")',
  'const input = JSON.parse(fs.readFileSync(0, "utf8"))',
  'const [mode, text, argv1] = process.argv.slice(2)',
  'if (input.text !== text || !fs.existsSync("cwd-sentinel")) process.exit(9)',
  'if (mode === "exit-failed") process.exit(7)',
  'if (mode === "link") fs.symlinkSync("../source.txt", "result.txt")',
  'if (mode === "artifact") fs.writeFileSync("result.txt", text)',
  'console.log(JSON.stringify({text, source: fs.readFileSync("../source.txt","utf8"), argv1}))',
  '} catch (error) { fs.appendFileSync("launches", String(error)); process.exit(1) }'
].join('\n')

it.skipIf(!supportsWorkspaceCommandHost())(
  'requires a published command and keeps a lost process outcome fenced across native Run recovery',
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-command-'))
    const projectPath = join(root, 'project')
    const file = join(root, 'pipeline.sqlite')
    const harness = createOrchestrationRpcHarness()
    const { runtime } = harness.setup(false, null)
    vi.stubEnv('ORCA_COMMAND_FIXTURE_SECRET', 'do not forward')
    const git = async (...args: string[]) => {
      expect((await runProcess({ program: 'git', args, cwd: projectPath })).code).toBe(0)
    }
    let store = new PipelineStore(file)
    let snapshot: AgentJournalSnapshot
    let responseText = 'Edited the source.'
    let deliveredPrompt: string | undefined
    const scripted = {
      deps: {},
      currentWorkAtRest: async () => ({ allowsObservation: () => true, working: () => false }),
      conversation: async () => ({
        journal: {
          reads: {
            operationWindow: async () => ({ snapshot }),
            input: async () => ({ answer: false })
          }
        }
      })
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The scripted Chat provider supplies the observer's read ports.
    setStructuredAgentSessionHost(scripted as unknown as StructuredAgentSessionHost)
    try {
      await mkdir(join(projectPath, 'checks'), { recursive: true })
      await git('init', '--quiet')
      await writeFile(join(projectPath, 'source.txt'), 'initial')
      await writeFile(join(projectPath, 'command.cjs'), script)
      await writeFile(join(projectPath, 'checks', 'cwd-sentinel'), 'tracked')
      await writeFile(join(projectPath, '.gitignore'), '/checks/launches\n/checks/result.txt\n')
      await git('add', '.')
      await git(
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=fixture@example.test',
        'commit',
        '-qm',
        'Initial'
      )
      const checkOut = async (id: string) => {
        const path = join(root, id)
        await git('worktree', 'add', '--detach', '--quiet', path)
        const gitWorktree = {
          ...storeWorktreeMeta({ instanceId: id }),
          id,
          path,
          repoId: projectId,
          head: '',
          branch: '',
          isBare: false,
          isMainWorktree: false
        }
        expect(gitWorktree.instanceId).toBe(id)
        return {
          ...gitWorktree,
          instanceId: id,
          hostId: 'local' as const,
          linkedItems: [],
          parentWorktreeId: null,
          childWorktreeIds: [],
          lineage: null,
          workspaceLineage: null,
          git: gitWorktree
        }
      }
      let workspace = await checkOut('mixed')
      vi.spyOn(runtime, 'showManagedWorktree').mockImplementation(async () => workspace)
      vi.spyOn(runtime, 'requireStore').mockReturnValue(
        partialRuntimeStore({
          getRepo: (id) =>
            id === projectId ? storeRepo({ id, path: projectPath, kind: 'git' }) : undefined
        })
      )
      vi.spyOn(runtime, 'getStructuredAgentSessionCreateSupport').mockResolvedValue({
        supported: true
      })
      type Catalog = NonNullable<Awaited<ReturnType<typeof runtime.structuredAgentModelCatalog>>>
      const catalog: Pick<Catalog, 'read'> = {
        read: async () => ({
          origin: 'probe',
          fetchedAt: 1,
          listingNamesConfiguredModel: true,
          models: [{ id: 'scripted', label: 'Scripted', isDefault: true, efforts: [] }]
        })
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Native launch resolution only calls read() on the catalog.
      vi.spyOn(runtime, 'structuredAgentModelCatalog').mockResolvedValue(catalog as Catalog)
      const assertWorkspace = async (selected: {
        id: string
        path: string
        instanceId: string
      }) => {
        if (
          selected.id !== workspace.id ||
          selected.instanceId !== workspace.instanceId ||
          selected.path !== workspace.path
        ) {
          throw new Error('pipeline_workspace_instance_changed')
        }
      }
      let loseProcessReceipt = false
      let loseRunSettlement = false
      const environment = (): WorkflowOperationEnvironment => ({
        store,
        templates: store.templatesV3,
        readHostConfig: () => undefined,
        assertWorkspace,
        sourceRevision: pipelineSourceRevision,
        wake: () => {},
        resources: new PipelineResourceService(store.resourcesV3, async () => ({
          ...workspace,
          projectId,
          kind: 'git'
        })),
        reports: store.resourcesV3.reports,
        operations: {
          read: (id) => store.operationsV3.read(id),
          reserve: (identity) => store.operationsV3.reserve(identity),
          facts: (...args) => store.operationsV3.facts(...args),
          update: (previous, patch) => {
            if (loseProcessReceipt && patch.execution) {
              throw new Error('pipeline_store_outcome_unknown')
            }
            return store.operationsV3.update(previous, patch)
          }
        },
        lookupClaim: async (...args) => store.workflowOperationClaim(...args),
        settle: async (input) => {
          if (loseRunSettlement) {
            throw new Error('pipeline_store_outcome_unknown')
          }
          return store.settleWorkflowOperation(input)
        },
        writeReport: async () => {
          throw new Error('Unexpected report delivery')
        }
      })
      const ports = () => ({
        ...pipelineV2RuntimePorts(runtime, assertWorkspace, store),
        workflowOperation: workflowOperationDispatch(environment()),
        startInvocation: (async (request, prompt, prepared) => {
          const sessionId = createOrcaSessionId(randomUUID)
          const result = await startScriptedWorkflowDispatch(
            runtime.getOrchestrationDb(),
            request.workspace.id,
            request,
            prompt,
            prepared,
            sessionId
          )
          deliveredPrompt = prompt
          await writeFile(join(request.workspace.path, 'source.txt'), 'agent edit')
          snapshot = readScriptedWorkflowSnapshot(prompt, [responseText], sessionId)
          return result
        }) satisfies ReturnType<typeof pipelineV2RuntimePorts>['startInvocation']
      })
      const unexpected = async () => {
        throw new Error('Unexpected legacy execution')
      }
      const controller = () =>
        new PipelineController(
          store,
          {
            start: unexpected,
            settled: unexpected,
            checks: unexpected,
            reviewCommit: unexpected,
            sourceRevision: pipelineSourceRevision
          },
          ports()
        )
      let runController = controller()
      Object.defineProperty(runtime, 'pipelineRuntime', {
        value: {
          get store() {
            return store
          },
          get controller() {
            return runController
          },
          get v2Ports() {
            return ports()
          },
          assertWorkspace,
          wake: () => {}
        }
      })
      const methods = [
        ...pipelineV3TemplateMethods({
          templates: () => store.templatesV3,
          operationRuntime: environment
        }),
        ...pipelineOperationMethods((ctx) => nativeWorkflowOperationRpcPort(ctx, environment()))
      ]
      const rpc = new RpcDispatcher({ runtime, methods })
      const paired = new RpcDispatcher({
        runtime,
        methods,
        callerScope: { kind: 'runtime-paired', grants: [] }
      })
      const call = async (method: string, params: Record<string, unknown>, client = rpc) => {
        const response = await client.dispatch({
          id: 'fixture',
          authToken: 'fixture',
          method,
          params
        })
        if (!response.ok) {
          throw new Error(response.error.message)
        }
        return response.result
      }
      const sha256 = (input: string | Uint8Array) =>
        createHash('sha256').update(input).digest('hex')
      const node = await runProcess({ program: 'node', args: ['-p', 'process.execPath'] })
      expect(node.code).toBe(0)
      const nodePath = node.stdout.trim()
      const program = { path: nodePath, sha256: sha256(await readFile(nodePath)) }
      const definition = (
        mode: string,
        result: WorkflowCommandDefinition['result']
      ): WorkflowCommandDefinition => ({
        program,
        script: { path: 'command.cjs', sha256: sha256(script) },
        argv: [mode, { input: 'text' }, literal],
        cwd: 'checks',
        timeoutMs: 10000,
        input: 'stdin-json',
        result
      })
      const review = (draft: WorkflowDraft) => {
        store.templatesV3.saveDraft({
          projectId,
          expectedRevision: 0,
          requestId: `save:${draft.draftId}`,
          jsonText: encodePipelineJson(draft)
        })
        const preview = store.templatesV3.preview({
          projectId,
          draftId: draft.draftId,
          expectedRevision: 1
        })
        const { key, compiledDigest: digest } = preview.receipt
        return {
          pin: { key, digest },
          publish: () =>
            store.templatesV3.publish({
              projectId,
              requestId: `publish:${draft.draftId}`,
              previewId: preview.previewId
            })
        }
      }
      const start = async (
        pin: ReturnType<typeof review>['pin'],
        client = rpc,
        input: Record<string, string> = { text: literal }
      ) => {
        const result = await call(
          'pipeline.v3.run.start',
          {
            ...pin,
            projectId,
            requestId: workspace.id,
            workspaceId: workspace.id,
            workspaceInstanceId: workspace.instanceId,
            inputs: { codec: 'canonical-json@1', jsonText: encodePipelineJson(input) }
          },
          client
        )
        expect(result).toHaveProperty('runId', expect.any(String))
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the RPC result was just checked.
        return (result as { runId: string }).runId
      }
      const json = review(
        fixtureDraft(
          'json-command',
          { kind: 'inline', definition: definition('json', { kind: 'json', maxBytes: 4096 }) },
          jsonOutput
        )
      )
      await expect(start(json.pin)).rejects.toThrow('pipeline_definition_digest_mismatch')
      json.publish()
      await expect(start(json.pin, paired)).rejects.toThrow('permission_denied')
      const mixed = review(
        fixtureDraft(
          'handoff',
          { kind: 'published', ...json.pin, stageId: 'command' },
          jsonOutput,
          true
        )
      )
      mixed.publish()
      const run = await start(mixed.pin)
      const original = store.getV2(run).sourceRevision
      await runController.advance(run)
      await runController.advance(run)
      expect(store.getV2(run)).toMatchObject({ stageId: 'command', state: 'running' })
      expect(store.getV2(run).sourceRevision).not.toBe(original)
      await runController.advance(run)
      const commandReceipt = store.operationsV3.read(
        workflowEffectId(store.getV2(run).invocations[1].id)
      )
      expect(
        commandReceipt?.execution?.exitCode,
        await readFile(join(workspace.path, 'checks', 'launches'), 'utf8')
      ).toBe(0)
      expect(await call('pipeline.v3.run.status', { projectId, runId: run })).toMatchObject({
        state: 'completed',
        outputs: { text: literal, source: 'agent edit', argv1: literal },
        decisions: [
          {
            decision: { kind: 'terminal', edgeId: 'command-verified', end: 'completed' },
            tested: [{ edgeId: 'command-verified', disposition: 'matched' }]
          }
        ]
      })
      const typed = fixtureDraft(
        'typed-handoff',
        { kind: 'published', ...json.pin, stageId: 'command' },
        jsonOutput,
        true
      )
      const [model, command] = typed.plan.stages
      if (model.kind !== 'model' || command.kind !== 'operation') {
        throw new Error('Agent and Command stages expected')
      }
      model.resultMode = 'json'
      model.outputSchema = argsSchema
      typed.plan.inputSchema = empty
      command.inputs.text = {
        from: 'acceptedStage',
        stageId: model.id,
        visit: 'causalLatest',
        key: 'text'
      }
      responseText = encodePipelineJson({ text: literal })
      const typedReview = review(typed)
      typedReview.publish()
      workspace = await checkOut('typed-workspace')
      const typedRun = await start(typedReview.pin, rpc, {})
      await runController.advance(typedRun)
      await runController.advance(typedRun)
      await runController.advance(typedRun)
      expect(await call('pipeline.v3.run.status', { projectId, runId: typedRun })).toMatchObject({
        state: 'completed',
        outputs: { text: literal, source: 'agent edit', argv1: literal },
        decisions: [
          {
            inputs: {
              bindings: [{ key: 'text', sourceVisit: { candidateId: expect.any(String) } }]
            }
          }
        ]
      })
      const direct = review(
        fixtureDraft(
          'direct',
          {
            kind: 'inline',
            definition: {
              program,
              argv: ['--version'],
              cwd: '.',
              timeoutMs: 10000,
              input: 'none',
              result: { kind: 'exit' }
            }
          },
          exitOutput
        )
      )
      direct.publish()
      workspace = await checkOut('direct-workspace')
      const succeeded = await start(direct.pin, rpc, {})
      await runController.advance(succeeded)
      expect(await call('pipeline.v3.run.status', { projectId, runId: succeeded })).toMatchObject({
        state: 'completed',
        outputs: { exitCode: 0 }
      })
      const exit = review(
        fixtureDraft(
          'exit',
          { kind: 'inline', definition: definition('exit-failed', { kind: 'exit' }) },
          exitOutput
        )
      )
      exit.publish()
      workspace = await checkOut('exit-workspace')
      const failed = await start(exit.pin)
      await runController.advance(failed)
      expect(store.getV2(failed).state).toBe('failed')
      expect(
        store.operationsV3.read(workflowEffectId(store.getV2(failed).invocations[0].id))
      ).toMatchObject({
        disposition: 'execution_failed',
        effect: { state: 'applied' },
        execution: { exitCode: 7 }
      })
      const artifact = review(
        fixtureDraft(
          'artifact',
          {
            kind: 'inline',
            definition: definition('artifact', {
              kind: 'artifact',
              path: 'checks/result.txt',
              maxBytes: 4096
            })
          },
          artifactOutput
        )
      )
      artifact.publish()
      workspace = await checkOut('artifact-workspace')
      const written = await start(artifact.pin)
      await runController.advance(written)
      expect(await call('pipeline.v3.run.status', { projectId, runId: written })).toMatchObject({
        state: 'completed',
        outputs: {
          path: 'checks/result.txt',
          bytes: Buffer.byteLength(literal),
          sha256: sha256(literal)
        }
      })
      const link = review(
        fixtureDraft(
          'link',
          {
            kind: 'inline',
            definition: definition('link', {
              kind: 'artifact',
              path: 'checks/result.txt',
              maxBytes: 4096
            })
          },
          artifactOutput
        )
      )
      link.publish()
      workspace = await checkOut('link-workspace')
      const rejected = await start(link.pin)
      await runController.advance(rejected)
      expect(store.getV2(rejected)).toMatchObject({
        state: 'reconciliation_required',
        reason: 'pipeline_command_workspace_path'
      })

      for (const withAgent of [false, true]) {
        const id = withAgent ? 'compose-agent' : 'compose-commands'
        const draft = fixtureDraft(
          id,
          { kind: 'published', ...json.pin, stageId: 'command' },
          jsonOutput,
          withAgent
        )
        draft.compilerProfile = WORKFLOW_COMPOSITION_PROFILE.id
        const verify = draft.plan.stages.at(-1)!
        const discover = {
          ...verify,
          id: 'discover',
          inputs: { ...verify.inputs },
          edges: [
            {
              id: 'source-ready',
              on: 'accepted',
              when: { op: 'eq', key: 'source', value: 'initial' },
              to: { stageId: draft.plan.entryStageId }
            },
            { id: 'source-unexpected', on: 'accepted', to: { end: 'failed' } }
          ]
        } satisfies WorkflowDraft['plan']['stages'][number]
        draft.commands!.discover = draft.commands!.command
        const input = {
          from: 'acceptedStage',
          stageId: 'discover',
          key: 'text',
          visit: 'causalLatest'
        } as const
        verify.inputs.text = input
        if (withAgent) {
          draft.plan.stages[0].inputs.text = input
          draft.plan.stages[0].inputSchema = argsSchema
        }
        draft.plan.entryStageId = discover.id
        draft.plan.stages.push(discover)
        draft.plan.maxVisits = draft.plan.stages.length
        const composed = review(draft)
        composed.publish()
        workspace = await checkOut(id)
        await expect(start(composed.pin, paired)).rejects.toThrow('permission_denied')
        await expect(start(composed.pin, rpc, {})).rejects.toThrow()
        responseText = 'Edited the source. The result is in source.txt.'
        const composedRun = await start(composed.pin)
        await runController.advance(composedRun)
        expect(store.getV2(composedRun).stageId).toBe(withAgent ? 'edit' : 'command')
        if (withAgent) {
          await runController.advance(composedRun)
          expect(deliveredPrompt).toContain(encodePipelineJson({ text: literal }))
          expect(deliveredPrompt).toContain('plain text')
          await runController.advance(composedRun)
          expect(await readFile(join(workspace.path, 'source.txt'), 'utf8')).toBe('agent edit')
          expect(store.getV2(composedRun).stageId).toBe('command')
        }
        loseRunSettlement = true
        await runController.advance(composedRun)
        const before = store.getV2(composedRun)
        const invocationId = before.activeInvocationId!
        const effectId = workflowEffectId(invocationId)
        expect(store.operationsV3.read(effectId)?.acceptance?.output).toMatchObject({
          text: literal,
          source: withAgent ? 'agent edit' : 'initial'
        })
        store.close()
        store = new PipelineStore(file)
        runController = controller()
        loseRunSettlement = false
        const reconciliation = {
          projectId,
          hostId: 'local',
          workspaceInstanceId: workspace.id,
          runId: composedRun,
          invocationId,
          effectId,
          expectedRunRevision: before.revision,
          requestId: `reconcile:${id}`
        }
        const recovered = await call('pipeline.v3.operation.reconcile', reconciliation)
        expect(recovered).toMatchObject({ receipt: { disposition: 'accepted' } })
        expect(await call('pipeline.v3.operation.reconcile', reconciliation)).toEqual(recovered)
        expect(await readFile(join(workspace.path, 'checks', 'launches'), 'utf8')).toBe(
          'once\nonce\n'
        )
        expect(
          await call('pipeline.v3.run.status', { projectId, runId: composedRun })
        ).toMatchObject({
          state: 'completed',
          outputs: { text: literal, source: withAgent ? 'agent edit' : 'initial' },
          operations: [
            { stageId: 'discover', disposition: 'accepted' },
            { stageId: 'command', disposition: 'accepted' }
          ],
          agents: withAgent
            ? [{ stageId: 'edit', observation: { rawResponse: responseText } }]
            : [],
          decisions: [
            { decision: { kind: 'next', edgeId: 'source-ready' } },
            {
              inputs: {
                bindings: [
                  { key: 'text', sourceVisit: { invocationId: `${composedRun}:invocation:1` } }
                ]
              }
            }
          ]
        })
      }

      workspace = await checkOut('lost-receipt')
      const uncertain = await start(json.pin)
      loseProcessReceipt = true
      await runController.advance(uncertain)
      const inv = store.getV2(uncertain).activeInvocationId!
      const effectId = workflowEffectId(inv)
      expect(store.operationsV3.read(effectId)).toMatchObject({
        phase: 'applying',
        effect: { state: 'unknown' },
        execution: null
      })
      store.close()
      store = new PipelineStore(file)
      runController = controller()
      loseProcessReceipt = false
      await restorePipelineV2(store, ports(), runController)
      const held = store.getV2(uncertain)
      expect(held.state).toBe('reconciliation_required')
      const request = {
        projectId,
        hostId: 'local',
        workspaceInstanceId: workspace.id,
        runId: uncertain,
        invocationId: inv,
        effectId,
        expectedRunRevision: held.revision,
        requestId: 'lookup-only'
      }
      const receipt = await call('pipeline.v3.operation.reconcile', request)
      expect(receipt).toMatchObject({
        receipt: { disposition: 'unknown', effect: { state: 'unknown' }, acceptance: null }
      })
      expect(await call('pipeline.v3.operation.reconcile', request)).toEqual(receipt)
      await runController.advance(uncertain)
      expect(await readFile(join(workspace.path, 'checks', 'launches'), 'utf8')).toBe('once\n')
    } finally {
      setStructuredAgentSessionHost(null)
      store.close()
      harness.cleanup()
      vi.unstubAllEnvs()
      vi.restoreAllMocks()
      await rm(root, { recursive: true, force: true })
    }
  },
  120_000
)
