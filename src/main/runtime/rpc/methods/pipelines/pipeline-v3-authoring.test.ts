import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { resolve } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { createPipelineV2RpcTestHarness } from './pipelines-v2.test-support'
import {
  partialRuntimeStore,
  storeRepo
} from '../../../pipelines/testing/pipeline-runtime-store.test-fixture'
import { spawnSourceControlAgent } from '../../../../text-generation/execution/source-control-agent-launch'
import { WorkflowAuthorSelection } from '../../../../../shared/pipelines/v3/workflow-authoring-contract'
import { decodeWorkflowDraft } from '../../../../../shared/pipelines/v3/workflow-compiler'
import { encodePipelineJson } from '../../../../../shared/pipelines/v3/canonical-json'

vi.mock('../../../../text-generation/execution/source-control-agent-launch', () => ({
  spawnSourceControlAgent: vi.fn()
}))

const schema = { type: 'object', properties: {}, required: [], additionalProperties: false }
const recovery = { unknown: 'reconcile', interrupted: 'ownerRetry' }
const complete = { id: 'finish', on: 'accepted', to: { end: 'completed' } }
const retiredStage = {
  id: 'verify',
  kind: 'checks',
  maxVisits: 1,
  inputs: {},
  inputSchema: schema,
  outputSchema: schema,
  acceptance: { ownerGate: false },
  recovery,
  executor: { checkIds: ['approved-format'] },
  edges: [complete, { id: 'reject', on: 'failed', to: { end: 'failed' } }]
}
const model = (agent: string, id: string) => ({
  id: 'write-notes',
  kind: 'model',
  prompt: 'Write project release notes.',
  maxVisits: 1,
  inputs: {},
  inputSchema: schema,
  outputSchema: schema,
  acceptance: { ownerGate: true },
  recovery,
  executor: { agent, model: { kind: 'explicit', id }, session: { kind: 'fresh' } },
  independent: true,
  evidenceProtocol: 'pinned-chat@1',
  edges: [complete]
})
const plan = (stages: { id: string }[]) => ({
  $defs: {},
  inputSchema: schema,
  outputSchema: schema,
  outputs: {},
  workspaceIsolation: 'reuseRunWorkspace',
  completionPolicy: 'workflow_complete',
  entryStageId: stages[0].id,
  maxVisits: stages.length,
  stages
})
const proposal = {
  id: 'export-notes',
  kind: 'command',
  title: 'Export notes',
  description: 'Render release notes.',
  afterStageId: 'write-notes',
  $defs: {},
  inputSchema: { ...schema, properties: { notes: { type: 'string' } }, required: ['notes'] },
  outputSchema: schema,
  implementation: { kind: 'script', language: 'javascript', text: 'console.log("notes")' },
  dependencies: ['Node.js']
}
const authoring = {
  title: 'Release notes',
  description: 'Write and check notes.',
  proposals: [proposal]
}

afterEach(() => vi.restoreAllMocks())

it('preserves scoped draft data across RPC and refuses unregistered work and model substitution', async () => {
  const { h, store, dispatcher } = createPipelineV2RpcTestHarness({ current: null })
  const scope = { projectId: 'project-1', expectedRuntimeId: 'runtime-v2' }
  const request = {
    ...scope,
    draftId: 'notes',
    releaseId: 'release-notes',
    description: 'Write and check release notes.'
  }
  const call = (method: string, params: unknown, signal?: AbortSignal) =>
    dispatcher.dispatch(
      { id: 'authoring', authToken: 'test', method: `pipeline.v3.template.${method}`, params },
      { signal }
    )
  const homes = {
    claude: resolve('private-claude-home'),
    pi: resolve('private-pi-home'),
    codex: resolve('private-codex-home')
  }
  const project = storeRepo({ id: scope.projectId, path: resolve('private-project'), kind: 'git' })
  const disconnected = new AbortController()
  let abortOnPrompt = false
  let reply = ''
  let exitCode = 0
  const requests: {
    model: string | undefined
    args: string[]
    prompt: string
    home: string | undefined
    cwd: string | undefined
  }[] = []
  vi.mocked(spawnSourceControlAgent).mockImplementation(({ args, env, cwd }) => {
    const stdin = new PassThrough()
    const stdout = new PassThrough()
    const stderr = new PassThrough()
    const child = Object.assign(new EventEmitter(), {
      stdin,
      stdout,
      stderr,
      pid: undefined,
      exitCode: null,
      signalCode: null,
      kill: () => true,
      leaderExited: false,
      ready: undefined,
      outcomeLost: false
    })
    let prompt = ''
    stdin.on('data', (chunk: Buffer) => {
      prompt += chunk.toString()
    })
    stdin.on('finish', () => {
      if (args.includes('mcp')) {
        stdout.write('[]')
        child.emit('exit', 0)
        child.emit('close', 0)
        return
      }
      requests.push({
        model: args[args.indexOf('--model') + 1],
        args,
        prompt,
        home: env?.PI_CODING_AGENT_DIR ?? env?.CODEX_HOME ?? env?.CLAUDE_CONFIG_DIR,
        cwd
      })
      if (abortOnPrompt) {
        disconnected.abort()
      }
      if (exitCode) {
        stderr.write('ERROR: The codex-fixture model is not supported when using this account.\n')
      } else {
        stdout.write(reply)
      }
      child.emit('exit', exitCode)
      child.emit('close', exitCode)
    })
    return child
  })
  try {
    vi.mocked(h.runtime.requireStore).mockReturnValue(
      partialRuntimeStore({
        getRepo: (id) => (id === scope.projectId ? project : undefined),
        getSettings: () => ({
          agentCmdOverrides: {
            claude: JSON.stringify(process.execPath),
            pi: JSON.stringify(process.execPath),
            codex: JSON.stringify(process.execPath)
          }
        })
      })
    )
    vi.spyOn(h.runtime, 'resolveStructuredAgentAccountHome').mockImplementation(async (agent) => {
      if (agent === 'claude') {
        return { variable: 'CLAUDE_CONFIG_DIR', path: homes.claude }
      }
      return agent === 'pi'
        ? { variable: 'PI_CODING_AGENT_DIR', path: homes.pi }
        : { variable: 'CODEX_HOME', path: homes.codex }
    })
    vi.spyOn(h.runtime, 'getStructuredAgentSessionCreateSupport').mockResolvedValue({
      supported: true
    })
    type Catalog = NonNullable<Awaited<ReturnType<typeof h.runtime.structuredAgentModelCatalog>>>
    const modelCatalog: Pick<Catalog, 'read'> = {
      read: async ({ agent }) => ({
        origin: 'probe',
        fetchedAt: 0,
        listingNamesConfiguredModel: false,
        models: [{ id: `${agent}-fixture`, label: agent, efforts: [], isDefault: true }]
      })
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Authoring performs only this catalog read against the fixture.
    vi.spyOn(h.runtime, 'structuredAgentModelCatalog').mockResolvedValue(modelCatalog as Catalog)
    const select = async (agent: string) => {
      const discovery = await call('discover', { ...scope, authorAgent: agent })
      expect(discovery).toMatchObject({ ok: true, result: { author: { available: true, agent } } })
      if (
        !discovery.ok ||
        !discovery.result ||
        typeof discovery.result !== 'object' ||
        !('author' in discovery.result)
      ) {
        throw new Error('Missing author discovery')
      }
      const selection = WorkflowAuthorSelection.pick({ agent: true, connectionId: true })
        .strip()
        .parse(discovery.result.author)
      return WorkflowAuthorSelection.parse({
        ...selection,
        model: `${agent}-fixture`
      })
    }
    const claude = await select('claude')
    const pi = await select('pi')
    const codex = await select('codex')
    const workflow = {
      compilerProfile: 'native-workflow@1',
      plan: plan([model('claude', 'claude-fixture')]),
      operations: {}
    }
    reply = encodePipelineJson({ workflow, authoring, missing: [] })
    const generated = await call('generate', { ...request, author: claude })
    if (!generated.ok) {
      throw new Error(JSON.stringify(generated.error))
    }
    expect(generated).toMatchObject({
      ok: true,
      result: {
        status: 'draft',
        draft: { ...workflow, authoring },
        diagnostics: [
          {
            code: 'component_requires_owner_preparation',
            proposalId: proposal.id,
            stageId: 'write-notes'
          }
        ]
      }
    })
    if (
      !generated.result ||
      typeof generated.result !== 'object' ||
      !('jsonText' in generated.result) ||
      typeof generated.result.jsonText !== 'string'
    ) {
      throw new Error('Draft missing')
    }
    const saved = store.templatesV3.saveDraft({
      projectId: scope.projectId,
      expectedRevision: 0,
      requestId: 'save-notes',
      jsonText: generated.result.jsonText
    })
    expect(
      decodeWorkflowDraft(store.templatesV3.loadDraft(scope.projectId, 'notes').jsonText)
    ).toEqual(saved.draft)
    const preview = store.templatesV3.preview({ ...scope, draftId: 'notes', expectedRevision: 1 })
    expect(preview.envelope.body).toEqual({
      key: preview.receipt.key,
      pins: preview.envelope.body.pins,
      plan: workflow.plan
    })
    expect(requests[0]).toMatchObject({ model: 'claude-fixture', home: homes.claude })
    expect(requests[0].args).toEqual(
      expect.arrayContaining(['--tools', '', '--strict-mcp-config', '--no-session-persistence'])
    )
    expect(requests[0].prompt).not.toContain('checkIds')
    for (const privateValue of [project.path, homes.claude]) {
      expect(requests[0].prompt).not.toContain(privateValue)
    }
    expect(requests[0].cwd).not.toBe(project.path)

    reply = encodePipelineJson({
      workflow: {
        ...workflow,
        plan: plan([retiredStage])
      },
      authoring,
      missing: []
    })
    expect(await call('generate', { ...request, author: claude })).toMatchObject({
      ok: false,
      error: {
        code: 'pipeline_workflow_authoring_failed',
        data: { diagnostics: [{ code: 'invalid_response' }] }
      }
    })
    const inventedOperation = {
      ...retiredStage,
      kind: 'operation',
      executor: undefined,
      target: { namespace: 'made-up', selector: 'runWorkspace' }
    }
    const { executor: _executor, ...operation } = inventedOperation
    reply = encodePipelineJson({
      workflow: {
        compilerProfile: 'native-workflow-operations@1',
        plan: plan([operation]),
        operations: {}
      },
      authoring: { ...authoring, proposals: [] },
      missing: []
    })
    expect(await call('generate', { ...request, author: claude })).toMatchObject({
      ok: false,
      error: { data: { diagnostics: [{ code: 'operation_unavailable', stageId: 'verify' }] } }
    })

    const single = {
      compilerProfile: 'native-workflow@1',
      plan: plan([model('pi', 'pi-fixture')]),
      operations: {}
    }
    reply = encodePipelineJson({
      workflow: single,
      authoring: { ...authoring, proposals: [] },
      missing: []
    })
    expect(await call('generate', { ...request, author: pi })).toMatchObject({
      ok: true,
      result: { status: 'draft', draft: single }
    })
    const piRequest = requests.at(-1)!
    expect(piRequest).toMatchObject({ model: 'pi-fixture', home: homes.pi })
    expect(piRequest.args).toEqual(
      expect.arrayContaining(['--no-tools', '--no-mcp', '--no-extensions'])
    )
    expect(piRequest.prompt).not.toContain('"checks"')

    reply = encodePipelineJson({
      workflow: null,
      authoring: { ...authoring, proposals: [] },
      missing: [
        {
          capability: 'external-service',
          description: 'The project has no registered service action.'
        }
      ]
    })
    expect(await call('generate', { ...request, author: pi })).toMatchObject({
      ok: true,
      result: { status: 'proposal', diagnostics: [{ code: 'capability_unavailable' }] }
    })
    const before = requests.length
    expect(
      await call('generate', { ...request, author: { ...pi, model: 'missing' } })
    ).toMatchObject({
      ok: false,
      error: { data: { diagnostics: [{ code: 'model_unavailable' }] } }
    })
    expect(
      await call('generate', { ...request, author: { ...pi, connectionId: claude.connectionId } })
    ).toMatchObject({
      ok: false,
      error: { data: { diagnostics: [{ code: 'connection_changed' }] } }
    })
    expect(requests).toHaveLength(before)

    exitCode = 1
    expect(await call('generate', { ...request, author: codex })).toMatchObject({
      ok: false,
      error: { data: { diagnostics: [{ code: 'generation_failed' }] } }
    })
    expect(requests.slice(before)).toMatchObject([{ model: 'codex-fixture', home: homes.codex }])
    expect(requests.at(-1)?.args).toContain('features.shell_tool=false')
    exitCode = 0
    abortOnPrompt = true
    expect(await call('generate', { ...request, author: pi }, disconnected.signal)).toMatchObject({
      ok: false
    })
  } finally {
    store.close()
    h.close()
  }
})
