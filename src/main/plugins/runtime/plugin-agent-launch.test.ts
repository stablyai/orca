import { afterEach, expect, it, vi } from 'vitest'
import type { AgentLaunchSurface } from '../../../shared/agent-launch/contracts/agent-launch-surface'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { stopStructuredAgentSessionRuntime } from '../../runtime/agent-session/installation/structured-agent-session-runtime'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { AGENT_LAUNCH_METHODS } from '../../runtime/rpc/methods/agent-launch/agent-launch'
import { createStructuredAgentSessionForWorktree } from '../../runtime/rpc/methods/structured-sessions/creation/structured-agent-session-create'
import { pluginHostCallRevoked } from '../workers/host-api/plugin-host-call-scope'
import { clearPluginOpenedTerminals } from '../workers/host-api/plugin-opened-terminals'
import { bindPluginHostServices } from '../workers/host-api/plugin-host-service-bindings'
import { pluginRuntimeRpc } from './plugin-runtime-rpc'
import { createPluginServiceHostCall } from './plugin-service-host-call'
import { wslClaudeProfile } from './plugin-claude-wsl-profile.test-fixture'

vi.mock(
  '../../runtime/rpc/methods/structured-sessions/creation/structured-agent-session-create',
  () => ({ createStructuredAgentSessionForWorktree: vi.fn() })
)

const plugin = 'test.launcher'
const prompt = 'Summarize the workspace'
const workspaceId = 'fixture-worktree'
const terminalId = 'term_fixture'
const sessionId = 'orca:fixture-chat'

afterEach(() => {
  vi.resetAllMocks()
  setStructuredAgentSessionHost(null)
  clearPluginOpenedTerminals(plugin)
})

function setup(agent: 'codex' | 'claude' = 'codex') {
  let preferChat = false
  let approved = true
  const delivered = Promise.withResolvers<boolean>()
  const deliverStartupFollowup = vi.fn(() => delivered.promise)
  const createTerminal = vi.fn(
    async (_workspace: string, options?: Parameters<OrcaRuntimeService['createTerminal']>[1]) => {
      if (options?.startupPrompt) {
        options.onStartupPromptCarry?.(true)
      }
      return { handle: terminalId }
    }
  )
  const focusLaunchedChatInHostWindow = vi.fn()
  const createChat = vi.mocked(createStructuredAgentSessionForWorktree)
  const setSessionTabVisibility = vi.fn()
  const ensureStructuredAgentSessionHost = vi.fn(async () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: hidden chat cleanup calls only this method.
    setStructuredAgentSessionHost({
      setSessionTabVisibility
    } as unknown as StructuredAgentSessionHost)
  })
  const resolveStructuredAgentSessionCreateIntent =
    vi.fn<OrcaRuntimeService['resolveStructuredAgentSessionCreateIntent']>()
  createChat.mockImplementation(async ({ firstMessage }) => ({
    ok: true,
    replayed: false,
    fence: 1,
    cursor: { epoch: 'fixture', sequence: 0 },
    value: {
      sessionId,
      fence: 1,
      ...(firstMessage
        ? {
            firstMessage: {
              clientMessageId: firstMessage.clientMessageId,
              fence: 1,
              payloadFingerprint: 'fixture',
              dispatchState: 'pending',
              providerItemId: null,
              reason: null,
              submittedAt: 1,
              resolvedAt: null
            }
          }
        : {}),
      page: {
        sessionId,
        epoch: 'fixture',
        direction: 'tail',
        items: [],
        removedItemIds: [],
        submissions: [],
        window: { oldest: null, newest: null, nextCursor: { epoch: 'fixture', sequence: 0 } },
        liveCursor: { epoch: 'fixture', sequence: 0 },
        hasOlder: false,
        hasNewer: false
      },
      unconfirmedClientMessageIds: []
    }
  }))
  const runtime = {
    getRuntimeId: () => 'fixture-runtime',
    requireStore: () => ({ getSettings: () => ({ nativeChatProviders: { [agent]: preferChat } }) }),
    showTerminalWorkspaceLaunchScope: async () => ({
      id: workspaceId,
      path: '/fixture-worktree',
      connectionId: null
    }),
    getStructuredAgentSessionCreateSupport: async () => ({ supported: true }),
    resolveStructuredAgentSessionCreateIntent,
    ensureStructuredAgentSessionHost,
    showTerminal: async () => ({ worktreeId: workspaceId }),
    isTerminalLaunchStarting: () => true,
    deliverStartupFollowup,
    createTerminal,
    focusLaunchedChatInHostWindow
  }
  const services = bindPluginHostServices({
    pluginsDataDir: '',
    delegate: {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fixture supplies the runtime methods reached by this launch.
      callRuntime: pluginRuntimeRpc(runtime as unknown as OrcaRuntimeService, AGENT_LAUNCH_METHODS),
      resolveActiveWorktreeContext: async () => null,
      listTerminals: async () => ({ terminals: [] }),
      sendTerminal: async () => ({ accepted: false }),
      dispatchPluginNotification: async () => ({ delivered: false })
    }
  })
  const hostCall = createPluginServiceHostCall((_plugin, caller) => ({
    grantedCapabilities: ['agent:launch'],
    services,
    audit: { record: async () => undefined },
    scope: {
      signal: caller?.signal,
      assertActive() {
        if (!approved) {
          throw pluginHostCallRevoked()
        }
      }
    }
  }))
  return {
    launch: (
      chatPreference: boolean,
      surface?: AgentLaunchSurface,
      firstPrompt?: string,
      signal?: AbortSignal
    ) => {
      preferChat = chatPreference
      return hostCall(
        plugin,
        'agent.launch',
        {
          workspaceId,
          agent,
          ...(surface ? { surface } : {}),
          ...(firstPrompt ? { prompt: firstPrompt } : {})
        },
        'worker',
        { signal }
      )
    },
    revoke: () => {
      approved = false
    },
    createChat,
    ensureStructuredAgentSessionHost,
    resolveStructuredAgentSessionCreateIntent,
    createTerminal,
    focusLaunchedChatInHostWindow,
    deliverStartupFollowup,
    delivered
  }
}

it('launches on the user’s CLI or Chat preference and submits the prompt in chat', async () => {
  const { launch, createChat, createTerminal, focusLaunchedChatInHostWindow } = setup()

  await expect(launch(false)).resolves.toEqual({ ok: true, value: { terminalId } })
  await expect(launch(true, undefined, prompt)).resolves.toEqual({
    ok: true,
    value: { sessionId }
  })

  expect(createTerminal).toHaveBeenCalledOnce()
  expect(createChat).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      activate: false,
      firstMessage: expect.objectContaining({
        body: expect.objectContaining({ blocks: [{ type: 'text', text: prompt }] })
      })
    })
  )
  expect(focusLaunchedChatInHostWindow).not.toHaveBeenCalled()
})

it.each(['prompted', 'empty'] as const)(
  'refreshes changed WSL Claude settings before provider start for %s plugin chats',
  async (launchKind) => {
    const fixture = setup('claude')
    const profile = await wslClaudeProfile(sessionId)
    const deny = { permissions: { deny: ['Read(./private.txt)'] } }
    let settingsAtLaunch: unknown
    try {
      const create = fixture.createChat.getMockImplementation()
      if (!create) {
        throw new Error('chat creation fixture is missing')
      }
      await profile.changeSettings(deny)
      fixture.createChat.mockImplementation(async (input) => {
        if (input.firstMessage) {
          settingsAtLaunch = await profile.start()
        }
        return create(input)
      })
      await expect(
        fixture.launch(true, 'chat', launchKind === 'prompted' ? prompt : undefined)
      ).resolves.toEqual({ ok: true, value: { sessionId } })
      if (launchKind === 'empty') {
        expect(profile.refresh).not.toHaveBeenCalled()
        settingsAtLaunch = await profile.start()
      }
      expect(settingsAtLaunch).toEqual(deny)
      expect(profile.refresh).toHaveBeenCalledOnce()
    } finally {
      await profile.close()
    }
  }
)

it('honors explicit surfaces and returns the CLI handle while its prompt waits for readiness', async () => {
  const { launch, createChat, createTerminal, deliverStartupFollowup, delivered } = setup()

  await expect(launch(false, 'chat')).resolves.toEqual({ ok: true, value: { sessionId } })
  try {
    await expect(launch(true, 'terminal', prompt)).resolves.toEqual({
      ok: true,
      value: { terminalId }
    })
    expect(createChat).toHaveBeenCalledOnce()
    expect(createChat).toHaveBeenCalledWith(
      expect.objectContaining({ atRest: true, publishTab: false })
    )
    expect(createTerminal).toHaveBeenCalledExactlyOnceWith(
      `id:${workspaceId}`,
      expect.objectContaining({ presentation: 'background' })
    )
    expect(deliverStartupFollowup).toHaveBeenCalledExactlyOnceWith(
      terminalId,
      { agent: 'codex', prompt },
      expect.anything()
    )
  } finally {
    delivered.resolve(true)
  }
})

async function holdChatPreparation(fixture: ReturnType<typeof setup>) {
  const actual = await vi.importActual<{
    createStructuredAgentSessionForWorktree: typeof createStructuredAgentSessionForWorktree
  }>('../../runtime/rpc/methods/structured-sessions/creation/structured-agent-session-create')
  fixture.createChat.mockImplementation(actual.createStructuredAgentSessionForWorktree)
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  fixture.resolveStructuredAgentSessionCreateIntent.mockImplementation(async (input) => {
    started.resolve()
    await release.promise
    return {
      envelope: { ...input.envelope, expectedRuntimeFence: null, payloadFingerprint: '' },
      location: {
        workspaceId,
        workspaceKind: 'git-worktree',
        executionHostId: 'local',
        wslDistro: null
      },
      agent: input.agent,
      provider: input.agent,
      runtimeKind: 'native',
      accountHome: { variable: 'CODEX_HOME', path: '/fixture-codex' }
    }
  })
  return { started: started.promise, release: release.resolve }
}

it.each(['abort', 'revoke'] as const)(
  'does not install a host for an empty chat after %s',
  async (cancel) => {
    const fixture = setup()
    const { started, release } = await holdChatPreparation(fixture)
    const controller = new AbortController()
    const launch = fixture.launch(true, undefined, undefined, controller.signal)
    await started
    if (cancel === 'abort') {
      controller.abort()
    } else {
      fixture.revoke()
    }
    release()

    await expect(launch).resolves.toMatchObject({ ok: false })
    expect(fixture.ensureStructuredAgentSessionHost).not.toHaveBeenCalled()
    expect(fixture.createTerminal).not.toHaveBeenCalled()
  }
)

it('drains in-flight chat preparation on shutdown without installing a host', async () => {
  const fixture = setup()
  const { started, release } = await holdChatPreparation(fixture)
  const launch = fixture.launch(true, 'chat', prompt)
  await started
  const stopped = stopStructuredAgentSessionRuntime({ trigger: 'quit' })
  release()

  await expect(launch).resolves.toMatchObject({ ok: false })
  await stopped
  expect(fixture.ensureStructuredAgentSessionHost).not.toHaveBeenCalled()
})

it('withholds the CLI prompt when approval is revoked during terminal creation', async () => {
  const { launch, revoke, createTerminal, deliverStartupFollowup, delivered } = setup()
  createTerminal.mockImplementationOnce(async () => {
    revoke()
    return { handle: terminalId }
  })

  try {
    await expect(launch(false, undefined, prompt)).resolves.toMatchObject({
      ok: false,
      code: 'consent_required'
    })
    expect(deliverStartupFollowup).not.toHaveBeenCalled()
  } finally {
    delivered.resolve(true)
  }
})
