import { EventEmitter } from 'node:events'
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { expect, it, vi } from 'vitest'
import { WorkflowAuthorSelection } from '../../../../../shared/pipelines/v3/workflow-authoring-contract'
import { agentModelCatalogFingerprint } from '../../../../native-chat/agent-model-catalog/agent-model-catalog-fingerprint'
import { probeOpenCodeCliVersion } from '../../../../opencode/model-launch/opencode-cli-version'
import { getOpenCodeCliCapabilities } from '../../../../../shared/agent-launch/startup/opencode-cli-version'
import { getAppEnvironment } from '../../../../../shared/app-lifecycle/app-environment'
import { getProfileUserDataPath } from '../../../../orca-profiles/profile-storage-paths'
import { spawnSourceControlAgent } from '../../../../text-generation/execution/source-control-agent-launch'
import {
  partialRuntimeStore,
  storeRepo
} from '../../../pipelines/testing/pipeline-runtime-store.test-fixture'
import { createPipelineV2RpcTestHarness } from './pipelines-v2.test-support'

vi.mock('../../../../opencode/model-launch/opencode-cli-version', { spy: true })
vi.mock('../../../../orca-profiles/profile-storage-paths', { spy: true })
vi.mock('../../../../text-generation/execution/source-control-agent-launch', { spy: true })

const model = { antigravity: 'gemini-3.5-flash', opencode2: 'openai/model-fixture#low' }
const reply = JSON.stringify({
  authoring: { title: 'Check release', description: 'Ask for a release check.', proposals: [] },
  workflow: null,
  missing: [{ capability: 'check', description: 'Request a project check.' }]
})

it('fences the pinned accounts and exact models before either API receives project text', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-authoring-connection-test-'))
  const { h, store, dispatcher } = createPipelineV2RpcTestHarness({ current: null })
  const scope = { projectId: 'project-1', expectedRuntimeId: 'runtime-v2' }
  const call = (method: string, params: unknown, signal?: AbortSignal) =>
    dispatcher.dispatch(
      { id: 'authoring', authToken: 'test', method: `pipeline.v3.template.${method}`, params },
      { signal }
    )
  const select = async (agent: keyof typeof model) => {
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
    const selected = WorkflowAuthorSelection.pick({ agent: true, connectionId: true })
      .strip()
      .parse(discovery.result.author)
    return { ...selected, model: model[agent] }
  }
  const request = {
    ...scope,
    draftId: 'd',
    releaseId: 'r',
    description: 'Request a release check.'
  }
  const antigravity = { variable: 'GEMINI_HOME', path: join(root, 'antigravity-agy-chat') }
  const opencode2 = { kind: 'opencode', locator: { kind: 'unmanaged' } } as const
  const homes = { antigravity, opencode2 }
  const opencodeEnv: Record<string, string> = {
    OPENCODE_DB: ':memory:',
    OPENCODE_CONFIG_DIR: join(root, 'user-config'),
    XDG_DATA_HOME: join(root, 'user-data'),
    OPENAI_API_KEY: 'opencode-account-one'
  }
  const geminiEnv: Record<string, string> = { GEMINI_API_KEY: 'antigravity-account-one' }
  const project = join(root, 'private-project')
  const providerCalls: { url: string; init?: RequestInit }[] = []
  let controller = new AbortController()
  let rejectModel = false
  let rejectGeneration = false
  let abortAtPath = ''
  let runningDirectory: string | undefined
  try {
    vi.spyOn(getAppEnvironment(), 'getPath').mockReturnValue(root)
    vi.mocked(getProfileUserDataPath).mockReturnValue(root)
    let version = '2.0.32'
    vi.mocked(probeOpenCodeCliVersion).mockImplementation(async () =>
      getOpenCodeCliCapabilities(version)
    )
    vi.mocked(spawnSourceControlAgent).mockImplementation(({ args, cwd, env }) => {
      expect(args[0]).toBe('serve')
      expect(args).toContain('--stdio')
      expect(env?.OPENAI_API_KEY).toBe('opencode-account-one')
      expect(env?.OPENCODE_CONFIG_DIR).toBe(cwd)
      expect(env?.OPENCODE_CONFIG_PROJECT_DISABLE).toBe('true')
      expect(env?.OPENCODE_DB).toBe(':memory:')
      expect(cwd).not.toBe(project)
      runningDirectory = cwd
      const stdin = new PassThrough()
      const stdout = new PassThrough()
      const status: { exitCode: number | null } = { exitCode: null }
      const child = Object.assign(new EventEmitter(), status, {
        stdin,
        stdout,
        stderr: new PassThrough(),
        pid: undefined,
        signalCode: null,
        kill: () => true,
        leaderExited: false,
        ready: undefined,
        outcomeLost: false
      })
      queueMicrotask(() => stdout.write('{"url":"http://127.0.0.1:5555"}\n'))
      stdin.once('finish', () => {
        child.exitCode = 0
        child.emit('close', 0)
      })
      return child
    })
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      providerCalls.push({ url, init })
      const { pathname } = new URL(url)
      if (pathname === abortAtPath) {
        controller.abort()
        init?.signal?.throwIfAborted()
      }
      if (rejectGeneration && init?.method === 'POST') {
        return new Response(null, { status: 401 })
      }
      switch (pathname) {
        case '/v1beta/models/gemini-3.5-flash':
          return Response.json({
            name: rejectModel ? 'models/different' : 'models/gemini-3.5-flash',
            supportedGenerationMethods: ['generateContent']
          })
        case '/v1beta/models/gemini-3.5-flash:generateContent':
          return Response.json({
            candidates: [{ finishReason: 'STOP', content: { parts: [{ text: reply }] } }]
          })
        case '/api/model':
          return Response.json({
            data: rejectModel
              ? []
              : [
                  {
                    providerID: 'openai',
                    id: 'model-fixture',
                    package: '@opencode/ai/providers/openai',
                    variants: [{ id: 'low' }, { id: 'high' }]
                  }
                ]
          })
        case '/api/provider/openai':
          return Response.json({ data: { integrationID: 'openai' } })
        case '/api/integration/openai':
          return Response.json({ data: { connections: [{ type: 'env', name: 'OPENAI_API_KEY' }] } })
        case '/api/experimental/generate':
          return Response.json({ data: { text: reply } })
        default:
          throw new Error(`Unexpected provider request ${pathname}`)
      }
    })
    vi.mocked(h.runtime.requireStore).mockReturnValue(
      partialRuntimeStore({
        getRepo: (id) => storeRepo({ id, kind: 'git', path: project }),
        getSettings: () => ({
          agentCmdOverrides: { opencode2: JSON.stringify(process.execPath) },
          agentDefaultEnv: { antigravity: geminiEnv, opencode2: opencodeEnv },
          antigravityChatAuth: { method: 'gemini-api-key' }
        })
      })
    )
    vi.spyOn(h.runtime, 'resolveStructuredAgentAccountHome').mockImplementation(async (agent) =>
      agent === 'antigravity' ? antigravity : opencode2
    )
    type Catalog = NonNullable<Awaited<ReturnType<typeof h.runtime.structuredAgentModelCatalog>>>
    const catalog: Pick<Catalog, 'read'> = {
      read: async ({ agent, expectedAccountFingerprint, waitForListing, selectedModel }) => {
        expect(waitForListing).toBe(selectedModel === 'openai/model-fixture')
        if (agent !== 'antigravity' && agent !== 'opencode2') {
          throw new Error('Unexpected catalog')
        }
        expect(expectedAccountFingerprint).toBe(
          agentModelCatalogFingerprint({ agent, accountHome: homes[agent], wslDistro: null })
        )
        return {
          origin: 'probe',
          fetchedAt: 0,
          listingNamesConfiguredModel: false,
          models: [
            { id: model[agent], label: agent, efforts: [], isDefault: false },
            ...(agent === 'opencode2'
              ? [
                  {
                    id: 'openai/model-fixture',
                    label: agent,
                    efforts: [
                      { value: 'high', label: 'High' },
                      { value: 'missing', label: 'Missing' }
                    ],
                    isDefault: false
                  }
                ]
              : [])
          ]
        }
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: authoring only reads this catalog.
    vi.spyOn(h.runtime, 'structuredAgentModelCatalog').mockResolvedValue(catalog as Catalog)
    for (const agent of ['antigravity', 'opencode2'] as const) {
      const author = await select(agent)
      providerCalls.length = 0
      expect(await call('generate', { ...request, author })).toMatchObject({
        ok: true,
        result: { status: 'proposal', author }
      })
      const writes = providerCalls.filter(({ init }) => init?.method === 'POST')
      expect(writes).toHaveLength(1)
      const payload = JSON.parse(String(writes[0].init?.body))
      const prompt: unknown =
        agent === 'antigravity' ? payload.contents[0].parts[0].text : payload.prompt
      expect(prompt).toEqual(expect.stringContaining(request.description))
      expect(prompt).not.toEqual(expect.stringContaining(root))
      if (agent === 'antigravity') {
        expect(writes[0].url).toBe(
          'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash:generateContent'
        )
        expect(new Headers(writes[0].init?.headers).get('x-goog-api-key')).toBe(
          'antigravity-account-one'
        )
        expect(payload).toEqual({ contents: [{ role: 'user', parts: [{ text: prompt }] }] })
      } else {
        expect(writes[0].url).toBe('http://127.0.0.1:5555/api/experimental/generate')
        expect(payload).toEqual({
          model: { providerID: 'openai', id: 'model-fixture', variant: 'low' },
          prompt
        })
      }

      providerCalls.length = 0
      rejectModel = true
      expect(await call('generate', { ...request, author })).toMatchObject({
        ok: false,
        error: { data: { diagnostics: [{ code: 'generation_failed' }] } }
      })
      expect(providerCalls.every(({ init }) => init?.method === 'GET')).toBe(true)
      rejectModel = false
      providerCalls.length = 0
      rejectGeneration = true
      expect(await call('generate', { ...request, author })).toMatchObject({
        ok: false,
        error: { data: { diagnostics: [{ code: 'generation_failed' }] } }
      })
      expect(
        providerCalls.filter(({ init }) => init?.method === 'POST').map(({ url }) => url)
      ).toEqual([writes[0].url])
      rejectGeneration = false
      providerCalls.length = 0
      const env = agent === 'antigravity' ? geminiEnv : opencodeEnv
      const key = agent === 'antigravity' ? 'GEMINI_API_KEY' : 'OPENAI_API_KEY'
      const prior = env[key]
      env[key] = 'next-account'
      expect(await call('generate', { ...request, author })).toMatchObject({
        ok: false,
        error: { data: { diagnostics: [{ code: 'connection_changed' }] } }
      })
      expect(providerCalls).toHaveLength(0)
      env[key] = prior

      controller = new AbortController()
      abortAtPath = new URL(writes[0].url).pathname
      expect(await call('generate', { ...request, author }, controller.signal)).toMatchObject({
        ok: false
      })
      expect(providerCalls.at(-1)?.init?.signal?.aborted).toBe(true)
      abortAtPath = ''
    }
    await expect(stat(runningDirectory!)).rejects.toMatchObject({ code: 'ENOENT' })
    const gemini = await select('antigravity')
    providerCalls.length = 0
    expect(
      await call('generate', { ...request, author: { ...gemini, effort: 'high' } })
    ).toMatchObject({
      ok: false,
      error: { data: { diagnostics: [{ code: 'effort_unavailable' }] } }
    })
    expect(providerCalls).toHaveLength(0)
    const author = await select('opencode2')
    const variantModel = { ...author, model: 'openai/model-fixture' }
    expect(
      await call('generate', { ...request, author: { ...variantModel, effort: 'missing' } })
    ).toMatchObject({
      ok: false,
      error: { data: { diagnostics: [{ code: 'effort_unavailable' }] } }
    })
    expect(providerCalls.some(({ init }) => init?.method === 'POST')).toBe(false)
    providerCalls.length = 0
    expect(
      await call('generate', { ...request, author: { ...variantModel, effort: 'high' } })
    ).toMatchObject({
      ok: true,
      result: { author: { ...variantModel, effort: 'high' } }
    })
    expect(
      JSON.parse(String(providerCalls.find(({ init }) => init?.method === 'POST')?.init?.body))
        .model
    ).toEqual({
      providerID: 'openai',
      id: 'model-fixture',
      variant: 'high'
    })
    providerCalls.length = 0
    version = '1.19.6'
    expect(await call('discover', { ...scope, authorAgent: 'opencode2' })).toMatchObject({
      ok: true,
      result: { author: { available: false, reason: 'isolated_adapter_unavailable' } }
    })
    expect(await call('generate', { ...request, author })).toMatchObject({
      ok: false,
      error: { data: { diagnostics: [{ code: 'isolated_adapter_unavailable' }] } }
    })
    expect(providerCalls).toHaveLength(0)
    version = '2.0.32'
    const config = join(root, 'active-opencode.json')
    await writeFile(config, '{"mcp":{"local":{"type":"local"}}}')
    opencodeEnv.OPENCODE_CONFIG = config
    expect(await call('generate', { ...request, author })).toMatchObject({
      ok: false,
      error: { data: { diagnostics: [{ code: 'isolated_adapter_unavailable' }] } }
    })
    expect(providerCalls).toHaveLength(0)
    expect(await call('discover', { ...scope, authorAgent: 'grok' })).toMatchObject({
      ok: true,
      result: { author: { available: false, reason: 'isolated_adapter_unavailable' } }
    })
  } finally {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    store.close()
    h.close()
    await rm(root, { recursive: true, force: true })
  }
})
