import { afterEach, expect, it, vi } from 'vitest'
import type { AgentLaunchSurface } from '../../../shared/agent-launch/contracts/agent-launch-surface'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { AGENT_LAUNCH_METHODS } from '../../runtime/rpc/methods/agent-launch/agent-launch'
import { createStructuredAgentSessionForWorktree } from '../../runtime/rpc/methods/structured-sessions/creation/structured-agent-session-create'
import { pluginHostCallRevoked } from '../workers/host-api/plugin-host-call-scope'
import { clearPluginOpenedTerminals } from '../workers/host-api/plugin-opened-terminals'
import { bindPluginHostServices } from '../workers/host-api/plugin-host-service-bindings'
import { pluginRuntimeRpc } from './plugin-runtime-rpc'
import { createPluginServiceHostCall } from './plugin-service-host-call'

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
  clearPluginOpenedTerminals(plugin)
})

function setup() {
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
  const hostCall = createPluginServiceHostCall(() => ({
    grantedCapabilities: ['agent:launch'],
    services,
    audit: { record: async () => undefined },
    scope: {
      assertActive() {
        if (!approved) {
          throw pluginHostCallRevoked()
        }
      }
    }
  }))
  return {
    launch: (chatPreference: boolean, surface?: AgentLaunchSurface, firstPrompt?: string) => {
      preferChat = chatPreference
      return hostCall(
        plugin,
        'agent.launch',
        {
          workspaceId,
          agent: 'codex',
          ...(surface ? { surface } : {}),
          ...(firstPrompt ? { prompt: firstPrompt } : {})
        },
        'worker'
      )
    },
    revoke: () => {
      approved = false
    },
    createChat,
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

it('honors explicit surfaces and returns the CLI handle while its prompt waits for readiness', async () => {
  const { launch, createChat, createTerminal, deliverStartupFollowup, delivered } = setup()

  await expect(launch(false, 'chat')).resolves.toEqual({ ok: true, value: { sessionId } })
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
