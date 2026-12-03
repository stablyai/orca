import { afterEach, expect, it, vi } from 'vitest'
import type { AgentLaunchSurface } from '../../../shared/agent-launch/contracts/agent-launch-surface'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { createRestTestRig } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-rest-test-rig.test-fixture'
import { stopStructuredAgentSessionRuntime } from '../../runtime/agent-session/installation/structured-agent-session-runtime'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { AGENT_LAUNCH_METHODS } from '../../runtime/rpc/methods/agent-launch/agent-launch'
import { createStructuredAgentSessionForWorktree } from '../../runtime/rpc/methods/structured-sessions/creation/structured-agent-session-create'
import { pluginHostCallRevoked } from '../workers/host-api/plugin-host-call-scope'
import { clearPluginOpenedTerminals } from '../workers/host-api/plugin-opened-terminals'
import { bindPluginHostServices } from '../workers/host-api/plugin-host-service-bindings'
import { pluginRuntimeRpc } from './plugin-runtime-rpc'
import { createPluginServiceHostCall } from './plugin-service-host-call'

// Its fake runtime has no answerLayoutWrite, which agent.launch waits on with the switch on.
vi.mock('../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: false
}))

vi.mock(
  '../../runtime/rpc/methods/structured-sessions/creation/structured-agent-session-create',
  () => ({ createStructuredAgentSessionForWorktree: vi.fn() })
)

const { createStructuredAgentSessionForWorktree: createRealChat } = await vi.importActual<{
  createStructuredAgentSessionForWorktree: typeof createStructuredAgentSessionForWorktree
}>('../../runtime/rpc/methods/structured-sessions/creation/structured-agent-session-create')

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

function setup(host?: StructuredAgentSessionHost) {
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
  const ensureStructuredAgentSessionHost = vi.fn(async () => {
    if (host) {
      setStructuredAgentSessionHost(host)
    }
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
    requireStore: () => ({ getSettings: () => ({ nativeChatProviders: { codex: preferChat } }) }),
    showTerminalWorkspaceLaunchScope: async () => ({
      id: workspaceId,
      path: '/fixture-worktree',
      connectionId: null
    }),
    getStructuredAgentSessionCreateSupport: async () => ({ supported: true }),
    resolveStructuredAgentSessionCreateIntent,
    ensureStructuredAgentSessionHost,
    publishStructuredAgentSessionTab: async () => {},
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
          agent: 'codex',
          ...(surface ? { surface } : {}),
          ...(firstPrompt === undefined ? {} : { prompt: firstPrompt })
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

it('rejects missing and blank Chat prompts before creating either surface', async () => {
  const fixture = setup()
  const failure = { ok: false, code: 'invalid_params', error: 'chat launches need a prompt' }
  await expect(fixture.launch(true)).resolves.toMatchObject(failure)
  await expect(fixture.launch(false, 'chat', '')).resolves.toMatchObject(failure)
  await expect(fixture.launch(true, undefined, '  \n')).resolves.toMatchObject(failure)
  expect(fixture.createChat).not.toHaveBeenCalled()
  expect(fixture.createTerminal).not.toHaveBeenCalled()
})

it('starts the chat provider with the supplied prompt and returns its session id', async () => {
  const rig = await createRestTestRig()
  const now = vi.spyOn(Date, 'now').mockReturnValue(rig.clock.now)
  try {
    const fixture = setup(rig.host)
    const { started, release } = holdChatPreparation(fixture)
    const launched = fixture.launch(true, undefined, prompt)
    await started
    release()
    await expect(launched).resolves.toMatchObject({
      ok: true,
      value: { sessionId: expect.any(String) }
    })
    await vi.waitFor(() => {
      expect(rig.adapter.dispatch).toHaveBeenCalled()
    })
  } finally {
    now.mockRestore()
    await rig.dispose()
  }
})

it('honors explicit surfaces and returns the CLI handle while its prompt waits for readiness', async () => {
  const { launch, createChat, createTerminal, deliverStartupFollowup, delivered } = setup()

  await expect(launch(false, 'chat', prompt)).resolves.toEqual({ ok: true, value: { sessionId } })
  try {
    await expect(launch(true, 'terminal', prompt)).resolves.toEqual({
      ok: true,
      value: { terminalId }
    })
    expect(createChat).toHaveBeenCalledOnce()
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

function holdChatPreparation(fixture: ReturnType<typeof setup>) {
  fixture.createChat.mockImplementation(createRealChat)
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
  'does not install a host for a prompted chat after %s',
  async (cancel) => {
    const fixture = setup()
    const { started, release } = holdChatPreparation(fixture)
    const controller = new AbortController()
    const launch = fixture.launch(true, undefined, prompt, controller.signal)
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
  const { started, release } = holdChatPreparation(fixture)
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
