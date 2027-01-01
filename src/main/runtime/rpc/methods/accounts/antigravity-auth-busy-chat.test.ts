import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AntigravityChatAuthConfig } from '#shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import type {
  AgentJournalMessageItem,
  AgentJournalTurnLifecycle
} from '#shared/agent-session/journal/agent-session-journal-types'
import { readAgentJournalTurn } from '#shared/agent-session/lifecycle/records/agent-session-turn-record'
import { agentSessionMessagePayload } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import { AcpStructuredSessionAdapter } from '../../../../acp/session/acp-structured-session-adapter'
import { acpStructuredAgentDefinition } from '../../../../acp/session/acp-structured-agent-definitions'
import { AcpScriptedAgent } from '../../../../acp/process/testing/acp-scripted-agent.test-support'
import { FakeAcpChild } from '../../../../acp/process/testing/acp-scripted-connection.test-fixture'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../../../../antigravity/acp/antigravity-acp-launch-spec'
import {
  ANTIGRAVITY_LAUNCH_GATE,
  antigravityChatSignIn
} from '../../../../antigravity/chat/antigravity-chat-account'
import { AGY_HOST_SELECTION } from '../../../../antigravity/accounts/agy-account-selection'
import type { StructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  HOST_TEST_SESSION,
  hostTestMessage,
  hostTestOperationId
} from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER
} from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { StructuredAgentRegistry } from '../../../../native-chat/agent-session-wire/providers/structured-agent-registry'
import { StructuredAgentSessionAdapterRouter } from '../../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-router'
import { eraseRpcMethods, type RpcContext } from '../../core'
import * as launchSupport from '../../../agent-session/launch/structured-agent-launch-support'
import * as credentials from '../../../../antigravity/login/agy-credential-presence'
import { agyHomeUsesGateway } from '../../../../antigravity/login/agy-non-google-auth'

vi.mock('../../../../antigravity/login/agy-non-google-auth', { spy: true })

const apiKeyStore = vi.hoisted((): { value: string | null; inEnvironment: boolean } => ({
  value: null,
  inEnvironment: false
}))

vi.mock('../../../../antigravity/chat/antigravity-chat-api-key', () => ({
  storeAntigravityChatApiKey: vi.fn(async (key: string) => {
    apiKeyStore.value = key
  }),
  clearAntigravityChatApiKey: vi.fn(async () => {
    apiKeyStore.value = null
  }),
  readAntigravityChatApiKeyStatus: async () => ({
    saved: apiKeyStore.value !== null,
    inEnvironment: apiKeyStore.inEnvironment
  })
}))

const { ANTIGRAVITY_ACCOUNT_METHODS } = await import('./antigravity-accounts')
const { restartIdleAgyChats } = await import('./antigravity-chat-backend')

const erasedMethods = eraseRpcMethods(ANTIGRAVITY_ACCOUNT_METHODS)
const findMethod = (name: string) => {
  const method = erasedMethods.find((entry) => entry.name === name)
  if (!method || 'stream' in method) {
    throw new Error(`Expected unary RPC method ${name}`)
  }
  return method
}

const saveApiKeyMethod = findMethod('accounts.antigravityChatApiKeySave')
const clearApiKeyMethod = findMethod('accounts.antigravityChatApiKeyClear')
const applyChatAuthMethod = findMethod('accounts.antigravityChatAuthApply')
const phoneMethod = findMethod('accounts.antigravityChatMethod')

const NATIVE_SESSION = 'sample-agy-session'
const PROMPT = 'session/prompt'
const CANCEL = 'session/cancel'

function modeConfigOptions() {
  return [
    {
      id: 'mode',
      category: 'mode',
      name: 'Permission mode',
      type: 'select' as const,
      currentValue: 'default',
      options: [{ value: 'default', name: 'Default' }]
    }
  ]
}

const disposals: (() => Promise<void> | void)[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  const errors: unknown[] = []
  for (const step of disposals.splice(0).toReversed()) {
    try {
      await step()
    } catch (error) {
      errors.push(error)
    }
  }
  apiKeyStore.value = null
  apiKeyStore.inEnvironment = false
  AGY_HOST_SELECTION.note({ selectedAccountId: null, accounts: [] })
  antigravityChatSignIn.set({ auth: 'unknown', flow: null })
  setStructuredAgentSessionHost(null)
  if (errors.length > 0) {
    throw new AggregateError(errors, 'Test cleanup failed')
  }
})

type HarnessOptions = {
  auth: AntigravityChatAuthConfig
  apiKey?: string | null
  selectedAccountId?: string | null
  beforeFlush?: () => Promise<void>
}

async function openAntigravityRpcHarness(options: HarnessOptions) {
  let settings: { antigravityChatAuth: AntigravityChatAuthConfig } = {
    antigravityChatAuth: options.auth
  }
  apiKeyStore.value = options.apiKey ?? null
  if (options.selectedAccountId) {
    AGY_HOST_SELECTION.note({
      selectedAccountId: options.selectedAccountId,
      accounts: [{ id: options.selectedAccountId, email: 'sample@example.invalid' }]
    })
  } else {
    AGY_HOST_SELECTION.note({ selectedAccountId: null, accounts: [] })
  }

  const appDataDir = await mkdtemp(join(tmpdir(), 'orca-agy-auth-busy-'))
  disposals.push(() => rm(appDataDir, { recursive: true, force: true }))

  const spec = {
    ...ANTIGRAVITY_LAUNCH_SPEC,
    account: {
      ...ANTIGRAVITY_LAUNCH_SPEC.account,
      prepare: undefined
    },
    prepareSessionStore: undefined,
    resumePreference: 'resume' as const
  }
  const agents: AcpScriptedAgent[] = []
  const children: FakeAcpChild[] = []
  const spawnedEnvs: Readonly<Record<string, string>>[] = []
  let getHost: (() => StructuredAgentSessionHost) | undefined

  const launch = async (input?: {
    identity?: { providerHandle?: { nativeId: string } | null }
  }) => {
    const id = input?.identity?.providerHandle?.nativeId
    const auth = settings.antigravityChatAuth
    const env: Record<string, string> = {
      ANTIGRAVITY_APP_DATA_DIR: appDataDir,
      ORCA_TEST_AUTH_METHOD: auth.method,
      ...(auth.method === 'gemini-api-key' && apiKeyStore.value !== null
        ? { GEMINI_API_KEY: apiKeyStore.value }
        : {})
    }
    return {
      spec,
      antigravityChatAuth: auth,
      command: spec.command,
      prefixArgs: [],
      args: [],
      cwd: tmpdir(),
      env,
      envToDelete: [],
      fullAccess: false,
      resume: id ? { sessionId: id, key: id, mayBeUnsaved: async () => false, lossKeys: [] } : null
    }
  }

  const makeAgent = () => {
    const agent = new AcpScriptedAgent()
    const pendingPrompts = new Map<string, Parameters<AcpScriptedAgent['reply']>[0]>()
    agent.on('initialize', (req) =>
      agent.reply(req, {
        protocolVersion: 1,
        authMethods: [
          { id: 'gemini-api-key', name: 'Gemini API Key' },
          { id: 'agent-platform', name: 'Agent Platform' }
        ],
        agentCapabilities: { sessionCapabilities: { resume: {} } }
      })
    )
    agent.on('authenticate', (req) => agent.reply(req, {}))
    const listedModels = {
      currentModelId: 'gemini-4-neon-high',
      availableModels: [{ modelId: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' }]
    }
    agent.on('session/new', (req) =>
      agent.reply(req, {
        sessionId: NATIVE_SESSION,
        models: listedModels,
        configOptions: modeConfigOptions()
      })
    )
    agent.on('session/resume', (req) =>
      agent.reply(req, {
        sessionId: NATIVE_SESSION,
        models: listedModels,
        configOptions: modeConfigOptions()
      })
    )
    agent.on('session/set_config_option', (req) =>
      agent.reply(req, { configOptions: modeConfigOptions() })
    )
    agent.on(PROMPT, (req) => {
      pendingPrompts.set(String(req.id), req)
    })
    agent.on(CANCEL, () => {
      for (const [id, req] of pendingPrompts) {
        pendingPrompts.delete(id)
        agent.reply(req, { stopReason: 'cancelled' })
      }
    })
    agents.push(agent)
    return agent
  }

  const adapter = new AcpStructuredSessionAdapter({
    spec,
    resolveLaunch: launch,
    readLaunch: () => launch(),
    dataDirectory: tmpdir(),
    readProcessStartTime: async () => 1,
    stopGraceMs: 2_000,
    connect: (input, connectOptions) => {
      spawnedEnvs.push({ ...input.env })
      const child = new FakeAcpChild(input, connectOptions, makeAgent())
      children.push(child)
      return child
    },
    onDispatchSettledLate: (settlement) => getHost?.().mutations.settleLateDispatch(settlement),
    onEvent: (event) => getHost?.().handleAdapterEvent(event)
  })
  const registry = new StructuredAgentRegistry([
    { definition: acpStructuredAgentDefinition(spec), adapter }
  ])
  const router = new StructuredAgentSessionAdapterRouter(registry, () => adapter.closeAll())
  const rig = await createQueuedMessageTestRig({
    attach: {
      provider: 'antigravity',
      agent: 'antigravity',
      providerHandle: undefined,
      accountHome: {
        variable: 'GEMINI_HOME',
        path: join(appDataDir, '.gemini')
      }
    },
    hostDeps: { agents: registry, adapter: router }
  })
  getHost = () => rig.host
  setStructuredAgentSessionHost(rig.host)

  const pendingIdleReleases = new Set<Promise<void>>()
  const releaseIdle = rig.host.releaseIdleSession
  rig.host.releaseIdleSession = (...args) => {
    const pending = releaseIdle(...args)
    pendingIdleReleases.add(pending)
    const cleanup = () => pendingIdleReleases.delete(pending)
    void pending.then(cleanup, cleanup)
    return pending
  }
  const settleIdleReleases = async () => {
    while (pendingIdleReleases.size > 0) {
      await Promise.all(pendingIdleReleases)
    }
  }

  let disposed = false
  const dispose = async () => {
    if (disposed) {
      return
    }
    disposed = true
    setStructuredAgentSessionHost(null)
    await settleIdleReleases()
    await rig.dispose()
    await router.closeAll()
    for (const agent of agents) {
      agent.close()
    }
  }
  disposals.push(dispose)

  const store = {
    getSettings: () => settings,
    updateSettings: (patch: Partial<typeof settings>) => {
      settings = { ...settings, ...patch }
    },
    updateSettingsAndFlush: async (
      patch: Partial<typeof settings>,
      flush?: { shouldUpdate?: (current: typeof settings) => boolean }
    ) => {
      await options.beforeFlush?.()
      if (flush?.shouldUpdate?.(settings) !== false) {
        settings = { ...settings, ...patch }
      }
    }
  }
  const rpcContext: RpcContext = {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tested RPC methods only read and update settings via requireStore().
    runtime: { parts: { host: { requireStore: () => store } } } as unknown as RpcContext['runtime'],
    caller: { kind: 'local-cli' }
  }

  const sendMessage = (text: string) => {
    const body: AgentJournalMessageItem = hostTestMessage(text)
    const clientOperationId = hostTestOperationId()
    const fence = rig.store.getRecord(HOST_TEST_SESSION)!.lease.runtimeFence
    const fields = { body: agentSessionMessagePayload(body) }
    const sent = rig.envelope(fields, 'agentSession.send', clientOperationId, HOST_TEST_SESSION)
    return rig.host.send(QUEUED_RIG_CALLER, {
      envelope: { ...sent, expectedRuntimeFence: fence },
      ...fields,
      body,
      userSend: true
    })
  }

  const waitForPrompt = async (agentIndex: number, promptIndex = 0) => {
    await eventually(() => expect(agents.length).toBeGreaterThan(agentIndex))
    const agent = agents[agentIndex]!
    const prompts = () => agent.frames.filter((frame) => frame.method === PROMPT)
    await eventually(() => expect(prompts()).toHaveLength(promptIndex + 1))
    return prompts()[promptIndex]!
  }

  const turns = async (): Promise<AgentJournalTurnLifecycle[]> => {
    const history = await rig.host.history({ sessionId: HOST_TEST_SESSION, direction: 'tail' })
    if (!history.ok) {
      throw new Error('history refused')
    }
    return history.page.items.flatMap((item) => {
      const turn = readAgentJournalTurn(item.body)
      return turn ? [turn] : []
    })
  }

  const waitForCompletedTurns = async (count: number) => {
    await eventually(async () => {
      expect(await turns()).toMatchObject(
        Array.from({ length: count }, () => ({ state: 'completed', outcome: 'success' }))
      )
    })
  }

  return {
    rig,
    agents,
    children,
    spawnedEnvs,
    rpcContext,
    sendMessage,
    waitForPrompt,
    turns,
    waitForCompletedTurns,
    settleIdleReleases,
    dispose
  }
}

describe('Antigravity key and auth changes let busy chats finish', () => {
  it('keeps the idle chat and key preference if the only gateway disappears before a phone switch', async () => {
    const chat = await openAntigravityRpcHarness({
      auth: { method: 'gemini-api-key' },
      apiKey: 'sample-key'
    })
    await chat.sendMessage('Keep this chat open.')
    const prompt = await chat.waitForPrompt(0)
    chat.agents[0]!.reply(prompt, { stopReason: 'end_turn' })
    await chat.waitForCompletedTurns(1)

    vi.spyOn(launchSupport, 'resolveHostStructuredAgentLaunchEnvironment').mockResolvedValue({})
    vi.spyOn(credentials, 'agyCredentialPresence').mockResolvedValue('absent')
    vi.mocked(agyHomeUsesGateway).mockResolvedValueOnce(true).mockResolvedValueOnce(false)
    await expect(
      phoneMethod.handler({ method: 'oauth-personal' }, chat.rpcContext)
    ).rejects.toThrow('Antigravity sign-in changed')
    expect(
      chat.rpcContext.runtime.parts.host.requireStore().getSettings().antigravityChatAuth?.method
    ).toBe('gemini-api-key')
    expect(chat.children[0]?.closed).toBe(false)
    ANTIGRAVITY_LAUNCH_GATE.enter(undefined).leave()
  })

  it('refuses an environment-only key removed while the phone write waits to apply', async () => {
    vi.spyOn(launchSupport, 'resolveHostStructuredAgentLaunchEnvironment').mockResolvedValue({
      GEMINI_API_KEY: 'sample-env'
    })
    vi.spyOn(credentials, 'agyCredentialPresence').mockResolvedValue('absent')
    vi.mocked(agyHomeUsesGateway).mockResolvedValueOnce(false)
    const chat = await openAntigravityRpcHarness({
      auth: { method: 'oauth-personal' },
      beforeFlush: async () => {
        apiKeyStore.inEnvironment = false
        chat.rpcContext.runtime.parts.host.requireStore().updateSettings?.({ agentDefaultEnv: {} })
      }
    })
    const store = chat.rpcContext.runtime.parts.host.requireStore()
    store.updateSettings?.({ agentDefaultEnv: { antigravity: { GEMINI_API_KEY: 'sample-env' } } })
    apiKeyStore.inEnvironment = true
    await expect(
      phoneMethod.handler({ method: 'gemini-api-key' }, chat.rpcContext)
    ).rejects.toThrow('Antigravity sign-in changed')
    expect(store.getSettings().antigravityChatAuth?.method).toBe('oauth-personal')
  })

  it('refreshes Google availability if the host signs out while switching to a key', async () => {
    vi.spyOn(launchSupport, 'resolveHostStructuredAgentLaunchEnvironment').mockResolvedValue({})
    const login = vi.spyOn(credentials, 'agyCredentialPresence').mockResolvedValue('present')
    vi.mocked(agyHomeUsesGateway).mockResolvedValueOnce(false).mockResolvedValueOnce(false)
    const chat = await openAntigravityRpcHarness({
      auth: { method: 'oauth-personal' },
      apiKey: 'sample-key',
      beforeFlush: async () => {
        login.mockResolvedValue('absent')
      }
    })
    await expect(
      phoneMethod.handler({ method: 'gemini-api-key' }, chat.rpcContext)
    ).resolves.toEqual({
      method: 'gemini-api-key',
      google: false,
      gateway: false,
      apiKey: true
    })
  })

  it('orders a desktop clear after an in-flight phone preference write', async () => {
    vi.spyOn(launchSupport, 'resolveHostStructuredAgentLaunchEnvironment').mockResolvedValue({})
    vi.spyOn(credentials, 'agyCredentialPresence').mockResolvedValue('absent')
    vi.mocked(agyHomeUsesGateway).mockResolvedValueOnce(false).mockResolvedValueOnce(false)
    let clearing: Promise<unknown> | undefined
    const chat = await openAntigravityRpcHarness({
      auth: { method: 'oauth-personal' },
      apiKey: 'sample-key',
      beforeFlush: async () => {
        clearing = Promise.resolve(clearApiKeyMethod.handler(undefined, chat.rpcContext))
        const status = findMethod('accounts.antigravityChatApiKeyStatus')
        await expect(status.handler(undefined, chat.rpcContext)).resolves.toMatchObject({
          saved: true
        })
      }
    })
    await expect(
      phoneMethod.handler({ method: 'gemini-api-key' }, chat.rpcContext)
    ).resolves.toMatchObject({ method: 'gemini-api-key' })
    await expect(clearing).resolves.toMatchObject({ saved: false })
  })

  it('lets a busy chat finish when the Gemini API key is saved, then relaunches with the new key on the next send', async () => {
    const chat = await openAntigravityRpcHarness({
      auth: { method: 'gemini-api-key' },
      apiKey: 'sample-key-old'
    })

    expect(await chat.sendMessage('First task.')).toMatchObject({ ok: true })
    const firstPrompt = await chat.waitForPrompt(0)
    await eventually(async () => {
      expect(await chat.turns()).toMatchObject([{ state: 'running' }])
    })
    expect(chat.spawnedEnvs[0]?.GEMINI_API_KEY).toBe('sample-key-old')

    await saveApiKeyMethod.handler({ apiKey: 'sample-key-new' }, chat.rpcContext)

    expect(chat.children[0]?.closed).toBe(false)
    expect(chat.agents[0]?.frames.filter((frame) => frame.method === CANCEL)).toHaveLength(0)
    expect(await chat.turns()).toMatchObject([{ state: 'running' }])

    chat.agents[0]!.reply(firstPrompt, { stopReason: 'end_turn' })
    await chat.waitForCompletedTurns(1)

    expect(await chat.sendMessage('Second task.')).toMatchObject({ ok: true })
    const secondPrompt = await chat.waitForPrompt(1)
    expect(chat.children[0]?.closed).toBe(true)
    expect(chat.spawnedEnvs[1]?.GEMINI_API_KEY).toBe('sample-key-new')

    chat.agents[1]!.reply(secondPrompt, { stopReason: 'end_turn' })
    await chat.waitForCompletedTurns(2)

    // A follow-up send after relaunch reuses the fresh child instead of retiring again.
    expect(await chat.sendMessage('Third task.')).toMatchObject({ ok: true })
    const thirdPrompt = await chat.waitForPrompt(1, 1)
    chat.agents[1]!.reply(thirdPrompt, { stopReason: 'end_turn' })
    await chat.waitForCompletedTurns(3)
    expect(chat.agents).toHaveLength(2)
  })

  it('lets a busy chat finish when the Gemini API key is removed, then relaunches without the old key on the next send', async () => {
    const chat = await openAntigravityRpcHarness({
      auth: { method: 'gemini-api-key' },
      apiKey: 'sample-key-to-clear',
      selectedAccountId: 'sample-account-1'
    })

    expect(await chat.sendMessage('First task.')).toMatchObject({ ok: true })
    const firstPrompt = await chat.waitForPrompt(0)
    await eventually(async () => {
      expect(await chat.turns()).toMatchObject([{ state: 'running' }])
    })
    expect(chat.spawnedEnvs[0]?.GEMINI_API_KEY).toBe('sample-key-to-clear')

    await clearApiKeyMethod.handler(undefined, chat.rpcContext)

    expect(chat.children[0]?.closed).toBe(false)
    expect(chat.agents[0]?.frames.filter((frame) => frame.method === CANCEL)).toHaveLength(0)

    chat.agents[0]!.reply(firstPrompt, { stopReason: 'end_turn' })
    await chat.waitForCompletedTurns(1)

    expect(await chat.sendMessage('Second task.')).toMatchObject({ ok: true })
    const secondPrompt = await chat.waitForPrompt(1)
    expect(chat.children[0]?.closed).toBe(true)
    expect(chat.spawnedEnvs[1]?.GEMINI_API_KEY).toBeUndefined()

    chat.agents[1]!.reply(secondPrompt, { stopReason: 'end_turn' })
    await chat.waitForCompletedTurns(2)
  })

  it('lets a busy chat finish on antigravityChatAuthApply while fencing new launches, then relaunches under the new method', async () => {
    const flushStarted = Promise.withResolvers<void>()
    const releaseFlush = Promise.withResolvers<void>()
    const chat = await openAntigravityRpcHarness({
      auth: { method: 'oauth-personal' },
      apiKey: 'sample-key-switched',
      beforeFlush: async () => {
        flushStarted.resolve()
        await releaseFlush.promise
      }
    })

    expect(await chat.sendMessage('First task.')).toMatchObject({ ok: true })
    const firstPrompt = await chat.waitForPrompt(0)
    await eventually(async () => {
      expect(await chat.turns()).toMatchObject([{ state: 'running' }])
    })
    expect(chat.spawnedEnvs[0]?.ORCA_TEST_AUTH_METHOD).toBe('oauth-personal')

    const applying = applyChatAuthMethod.handler({ method: 'gemini-api-key' }, chat.rpcContext)
    try {
      await flushStarted.promise

      // Launches are fenced during auth apply, while the busy chat's retained child stays alive.
      expect(() => ANTIGRAVITY_LAUNCH_GATE.enter(undefined)).toThrow(
        "Antigravity's setup is changing on this host"
      )
      expect(chat.children[0]?.closed).toBe(false)
      expect(chat.agents[0]?.frames.filter((frame) => frame.method === CANCEL)).toHaveLength(0)
    } finally {
      releaseFlush.resolve()
      await Promise.resolve(applying).catch(() => undefined)
    }
    await expect(applying).resolves.toEqual({ method: 'gemini-api-key' })
    expect(chat.children[0]?.closed).toBe(false)
    const afterSwitch = await chat.rig.host.history({
      sessionId: HOST_TEST_SESSION,
      direction: 'tail'
    })
    expect(
      afterSwitch.ok &&
        afterSwitch.page.items.some(
          (item) => item.body.kind === 'status' && item.body.providerFrame?.provider === 'orca'
        )
    ).toBe(false)

    chat.agents[0]!.reply(firstPrompt, { stopReason: 'end_turn' })
    await chat.waitForCompletedTurns(1)

    expect(await chat.sendMessage('Second task.')).toMatchObject({ ok: true })
    const secondPrompt = await chat.waitForPrompt(1)
    expect(chat.children[0]?.closed).toBe(true)
    expect(chat.spawnedEnvs[1]?.ORCA_TEST_AUTH_METHOD).toBe('gemini-api-key')
    expect(chat.spawnedEnvs[1]?.GEMINI_API_KEY).toBe('sample-key-switched')

    chat.agents[1]!.reply(secondPrompt, { stopReason: 'end_turn' })
    await chat.waitForCompletedTurns(2)
  })

  it('stops idle chats immediately as resting evictions with deathEvidence.evictedIdle set', async () => {
    const chat = await openAntigravityRpcHarness({
      auth: { method: 'gemini-api-key' },
      apiKey: 'sample-key-idle-1'
    })

    expect(await chat.sendMessage('Idle check 1.')).toMatchObject({ ok: true })
    const firstPrompt = await chat.waitForPrompt(0)
    chat.agents[0]!.reply(firstPrompt, { stopReason: 'end_turn' })
    await chat.waitForCompletedTurns(1)

    await saveApiKeyMethod.handler({ apiKey: 'sample-key-idle-2' }, chat.rpcContext)
    expect(chat.children[0]?.closed).toBe(true)
    expect(chat.rig.store.getRecord(HOST_TEST_SESSION)?.lease.claimStatus).toBe('released')
    expect(chat.rig.store.getRecord(HOST_TEST_SESSION)?.lease.deathEvidence?.evictedIdle).toBe(true)

    expect(await chat.sendMessage('Idle check 2.')).toMatchObject({ ok: true })
    const secondPrompt = await chat.waitForPrompt(1)
    expect(chat.spawnedEnvs[1]?.GEMINI_API_KEY).toBe('sample-key-idle-2')
    chat.agents[1]!.reply(secondPrompt, { stopReason: 'end_turn' })
    await chat.waitForCompletedTurns(2)

    await applyChatAuthMethod.handler(
      { method: 'agent-platform', gcpProject: 'sample-project', gcpLocation: 'global' },
      chat.rpcContext
    )
    expect(chat.children[1]?.closed).toBe(true)
    expect(chat.rig.store.getRecord(HOST_TEST_SESSION)?.lease.claimStatus).toBe('released')
    expect(chat.rig.store.getRecord(HOST_TEST_SESSION)?.lease.deathEvidence?.evictedIdle).toBe(true)
  })

  it('leaves Antigravity chats untouched when saving a Gemini API key under a non-key auth method', async () => {
    const chat = await openAntigravityRpcHarness({
      auth: { method: 'oauth-personal' }
    })

    expect(await chat.sendMessage('Google turn 1.')).toMatchObject({ ok: true })
    const firstPrompt = await chat.waitForPrompt(0)
    chat.agents[0]!.reply(firstPrompt, { stopReason: 'end_turn' })
    await chat.waitForCompletedTurns(1)

    await saveApiKeyMethod.handler({ apiKey: 'sample-key-unused' }, chat.rpcContext)

    expect(chat.children[0]?.closed).toBe(false)
    expect(chat.rig.store.getRecord(HOST_TEST_SESSION)?.lease.claimStatus).not.toBe('released')

    expect(await chat.sendMessage('Google turn 2.')).toMatchObject({ ok: true })
    const secondPrompt = await chat.waitForPrompt(0, 1)
    chat.agents[0]!.reply(secondPrompt, { stopReason: 'end_turn' })
    await chat.waitForCompletedTurns(2)
    expect(chat.agents).toHaveLength(1)
  })

  it('does not relaunch a Google-account chat when the Google-account switch is stuck, while keyless chats still relaunch', async () => {
    const googleChat = await openAntigravityRpcHarness({
      auth: { method: 'oauth-personal' },
      selectedAccountId: 'sample-account-a'
    })

    expect(await googleChat.sendMessage('Google task 1.')).toMatchObject({ ok: true })
    const firstGooglePrompt = await googleChat.waitForPrompt(0)
    await eventually(async () => {
      expect(await googleChat.turns()).toMatchObject([{ state: 'running' }])
    })
    expect(googleChat.rig.host.reads.childAccountKey(HOST_TEST_SESSION)).toBe('sample-account-a')

    // Switch to account B while busy, then mark the switch stuck so target() returns null.
    AGY_HOST_SELECTION.note({
      selectedAccountId: 'sample-account-b',
      accounts: [
        { id: 'sample-account-a', email: 'alpha@example.invalid' },
        { id: 'sample-account-b', email: 'beta@example.invalid' }
      ]
    })
    restartIdleAgyChats({ runtime: 'host' })
    await googleChat.settleIdleReleases()
    expect(googleChat.children[0]?.closed).toBe(false)
    AGY_HOST_SELECTION.prepared({
      key: 'sample-account-a',
      target: 'sample-account-b',
      failure: 'sample keychain locked'
    })
    expect(AGY_HOST_SELECTION.target()).toBeNull()

    googleChat.agents[0]!.reply(firstGooglePrompt, { stopReason: 'end_turn' })
    await googleChat.waitForCompletedTurns(1)

    // Next send must keep the working child instead of relaunching into a stuck switch.
    expect(await googleChat.sendMessage('Google task 2.')).toMatchObject({ ok: true })
    const secondGooglePrompt = await googleChat.waitForPrompt(0, 1)
    expect(googleChat.children[0]?.closed).toBe(false)
    expect(googleChat.agents).toHaveLength(1)
    googleChat.agents[0]!.reply(secondGooglePrompt, { stopReason: 'end_turn' })
    await googleChat.waitForCompletedTurns(2)
    await googleChat.dispose()

    // Keyless API-key chats still relaunch on key save even while target() is null.
    const keyChat = await openAntigravityRpcHarness({
      auth: { method: 'gemini-api-key' },
      apiKey: 'sample-key-stuck-1',
      selectedAccountId: 'sample-account-b'
    })
    AGY_HOST_SELECTION.prepared({
      key: 'sample-account-a',
      target: 'sample-account-b',
      failure: 'sample keychain locked'
    })
    expect(AGY_HOST_SELECTION.target()).toBeNull()

    expect(await keyChat.sendMessage('Key task 1.')).toMatchObject({ ok: true })
    const firstKeyPrompt = await keyChat.waitForPrompt(0)
    await eventually(async () => {
      expect(await keyChat.turns()).toMatchObject([{ state: 'running' }])
    })
    await saveApiKeyMethod.handler({ apiKey: 'sample-key-stuck-2' }, keyChat.rpcContext)
    keyChat.agents[0]!.reply(firstKeyPrompt, { stopReason: 'end_turn' })
    await keyChat.waitForCompletedTurns(1)

    expect(await keyChat.sendMessage('Key task 2.')).toMatchObject({ ok: true })
    const secondKeyPrompt = await keyChat.waitForPrompt(1)
    expect(keyChat.spawnedEnvs[1]?.GEMINI_API_KEY).toBe('sample-key-stuck-2')
    keyChat.agents[1]!.reply(secondKeyPrompt, { stopReason: 'end_turn' })
    await keyChat.waitForCompletedTurns(2)
  })

  it('relaunches a busy Google-account chat on an auth-method change even when a Google-account switch is stuck', async () => {
    const chat = await openAntigravityRpcHarness({
      auth: { method: 'oauth-personal' },
      apiKey: 'sample-key-stuck-auth',
      selectedAccountId: 'sample-account-a'
    })

    expect(await chat.sendMessage('Google auth task 1.')).toMatchObject({ ok: true })
    const firstPrompt = await chat.waitForPrompt(0)
    await eventually(async () => {
      expect(await chat.turns()).toMatchObject([{ state: 'running' }])
    })
    expect(chat.rig.host.reads.childAccountKey(HOST_TEST_SESSION)).toBe('sample-account-a')
    expect(chat.spawnedEnvs[0]?.ORCA_TEST_AUTH_METHOD).toBe('oauth-personal')

    // Switch to account B while busy and mark the switch stuck so target() returns null.
    AGY_HOST_SELECTION.note({
      selectedAccountId: 'sample-account-b',
      accounts: [
        { id: 'sample-account-a', email: 'alpha@example.invalid' },
        { id: 'sample-account-b', email: 'beta@example.invalid' }
      ]
    })
    restartIdleAgyChats({ runtime: 'host' })
    await chat.settleIdleReleases()
    expect(chat.children[0]?.closed).toBe(false)
    AGY_HOST_SELECTION.prepared({
      key: 'sample-account-a',
      target: 'sample-account-b',
      failure: 'sample keychain locked'
    })
    expect(AGY_HOST_SELECTION.target()).toBeNull()

    // Changing the auth method while busy and stuck still retires the running child for next send.
    await expect(
      applyChatAuthMethod.handler({ method: 'gemini-api-key' }, chat.rpcContext)
    ).resolves.toEqual({ method: 'gemini-api-key' })
    expect(chat.children[0]?.closed).toBe(false)
    expect(chat.agents[0]?.frames.filter((frame) => frame.method === CANCEL)).toHaveLength(0)

    chat.agents[0]!.reply(firstPrompt, { stopReason: 'end_turn' })
    await chat.waitForCompletedTurns(1)

    expect(await chat.sendMessage('Google auth task 2.')).toMatchObject({ ok: true })
    const secondPrompt = await chat.waitForPrompt(1)
    expect(chat.children[0]?.closed).toBe(true)
    expect(chat.spawnedEnvs[1]?.ORCA_TEST_AUTH_METHOD).toBe('gemini-api-key')
    expect(chat.spawnedEnvs[1]?.GEMINI_API_KEY).toBe('sample-key-stuck-auth')
    chat.agents[1]!.reply(secondPrompt, { stopReason: 'end_turn' })
    await chat.waitForCompletedTurns(2)

    // A follow-up send reuses the fresh API-key child instead of relaunching again.
    expect(await chat.sendMessage('Google auth task 3.')).toMatchObject({ ok: true })
    const thirdPrompt = await chat.waitForPrompt(1, 1)
    chat.agents[1]!.reply(thirdPrompt, { stopReason: 'end_turn' })
    await chat.waitForCompletedTurns(3)
    expect(chat.agents).toHaveLength(2)
  })
})
