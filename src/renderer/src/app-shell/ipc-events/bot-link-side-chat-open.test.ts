// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BotSchema, type Bot } from '#shared/bot-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'

const mocks = vi.hoisted(() => ({
  callRuntimeRpc: vi.fn(),
  openBotChatTab: vi.fn(),
  openBotHomeTab: vi.fn(),
  openBotHome: vi.fn(),
  toastInfo: vi.fn(),
  toastError: vi.fn(),
  recordBreadcrumb: vi.fn(),
  listeners: new Set<(state: Record<string, unknown>, prev: Record<string, unknown>) => void>(),
  state: {
    activeWorktreeId: 'folder:other',
    activeWorkspaceExecutionHostId: 'local',
    activeView: 'terminal',
    groupsByWorktree: {},
    activeGroupIdByWorktree: {},
    unifiedTabsByWorktree: {},
    fetchFolderWorkspaces: vi.fn().mockResolvedValue(undefined)
  }
}))

vi.mock('sonner', () => ({
  toast: { info: mocks.toastInfo, error: mocks.toastError, success: vi.fn() }
}))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: mocks.callRuntimeRpc
}))
vi.mock('@/store', () => ({
  useAppStore: {
    getState: () => mocks.state,
    subscribe: (
      listener: (state: Record<string, unknown>, prev: Record<string, unknown>) => void
    ) => {
      mocks.listeners.add(listener)
      return () => mocks.listeners.delete(listener)
    }
  }
}))
vi.mock('@/components/bots/chats/bot-session-open', () => ({
  openBotChatTab: mocks.openBotChatTab
}))
vi.mock('@/lib/bot-home-open', () => ({
  openBotHome: mocks.openBotHome,
  openBotHomeTab: mocks.openBotHomeTab,
  openBotChat: vi.fn(),
  openBotHomeTabById: vi.fn(),
  openBotWorkspace: vi.fn()
}))
vi.mock('@/diagnostics/crash-reporting/crash-breadcrumb-recorder', () => ({
  recordRendererCrashBreadcrumb: mocks.recordBreadcrumb
}))
vi.mock('@/runtime/hosts/display/execution-host-display-label', () => ({
  selectExecutionHostDisplayLabel: (_state: unknown, hostId: string) => hostId
}))

import { openBotLink } from './bot-deep-link-open'
import { cancelPendingBotThreadOpen } from '@/lib/agent-session/open/bot-thread-open-lifecycle'
import { publishBots, setBotHostListing, stampBotHost } from '@/lib/bot-catalog-snapshot'

function makeBot(id: string, hostId: ExecutionHostId = LOCAL_EXECUTION_HOST_ID): Bot {
  return stampBotHost(
    hostId,
    BotSchema.parse({
      id,
      hostId: LOCAL_EXECUTION_HOST_ID,
      name: `Bot ${id}`,
      folder: id,
      folderWorkspaceId: `home-${id}`,
      agent: 'claude',
      avatar: null,
      paused: false,
      notifications: { needsPermission: false, taskComplete: false, couldNotFinish: false },
      members: [],
      slack: null,
      createdAt: 1,
      updatedAt: 1
    })
  )
}

function navigateAway(nextWorktreeId: string): void {
  const prev = { ...mocks.state }
  mocks.state.activeWorktreeId = nextWorktreeId
  for (const listener of mocks.listeners) {
    listener(mocks.state, prev)
  }
}

async function waitOutcome(payload: Record<string, unknown>): Promise<void> {
  await vi.waitFor(() => {
    expect(mocks.recordBreadcrumb).toHaveBeenCalledWith('bot_deep_link_outcome', {
      kind: 'new-side-chat',
      ...payload
    })
  })
}

function expectNoSessionStart(): void {
  expect(mocks.callRuntimeRpc).not.toHaveBeenCalledWith(
    expect.anything(),
    'bots.session.start',
    expect.anything()
  )
}

beforeEach(() => {
  cancelPendingBotThreadOpen()
  mocks.state.activeWorktreeId = 'folder:other'
  mocks.listeners.clear()
  mocks.callRuntimeRpc.mockReset()
  mocks.openBotChatTab.mockReset().mockResolvedValue(true)
  mocks.openBotHomeTab.mockReset().mockResolvedValue(true)
  mocks.openBotHome.mockReset()
  mocks.toastInfo.mockReset()
  mocks.toastError.mockReset()
  mocks.recordBreadcrumb.mockReset()
  setBotHostListing({
    hosts: [{ hostId: LOCAL_EXECUTION_HOST_ID, state: 'live' }],
    updateNeeded: []
  })
  publishBots([], { threadReplies: true, webhooks: false }, LOCAL_EXECUTION_HOST_ID)
})

afterEach(() => {
  cancelPendingBotThreadOpen()
  vi.restoreAllMocks()
})

describe('desktop new-side-chat bot deep link', () => {
  it('resolves the bot, starts a side chat via bots.session.start, and opens it via openBotChatTab', async () => {
    const bot = makeBot('bot-side-1')
    publishBots([bot], { threadReplies: true, webhooks: false }, LOCAL_EXECUTION_HOST_ID)
    mocks.callRuntimeRpc.mockResolvedValue({ sessionId: 'side-chat-101' })

    openBotLink({ kind: 'new-side-chat', botId: bot.id })

    await vi.waitFor(() => {
      expect(mocks.openBotChatTab).toHaveBeenCalledTimes(1)
    })

    expect(mocks.callRuntimeRpc).toHaveBeenCalledWith({ kind: 'local' }, 'bots.session.start', {
      botId: bot.id
    })
    expect(mocks.openBotChatTab).toHaveBeenCalledWith(
      expect.objectContaining({ id: bot.id }),
      'side-chat-101',
      expect.objectContaining({ stop: expect.any(Function), moved: expect.any(Function) })
    )
    expect(mocks.openBotHomeTab).not.toHaveBeenCalled()
    expect(mocks.recordBreadcrumb).toHaveBeenCalledWith('bot_deep_link_received', {
      kind: 'new-side-chat',
      botId: bot.id
    })
    expect(mocks.recordBreadcrumb).toHaveBeenCalledWith('bot_deep_link_outcome', {
      kind: 'new-side-chat',
      outcome: 'opened',
      botId: bot.id,
      sessionId: 'side-chat-101'
    })
    expect(mocks.listeners.size).toBe(0)
  })

  it('logs missing, ambiguous, and unreachable outcomes without calling bots.session.start', async () => {
    // Missing bot (after refresh returns empty).
    mocks.callRuntimeRpc.mockResolvedValue({ bots: [] })
    openBotLink({ kind: 'new-side-chat', botId: 'unknown-bot' })
    await waitOutcome({ outcome: 'missing', botId: 'unknown-bot' })
    expectNoSessionStart()
    expect(mocks.listeners.size).toBe(0)

    // Ambiguous (same bot id on two hosts -> pick).
    mocks.recordBreadcrumb.mockReset()
    mocks.callRuntimeRpc.mockReset().mockResolvedValue({ bots: [] })
    const peerHost: ExecutionHostId = 'runtime:peer-dup'
    const dupLocal = makeBot('bot-dup', LOCAL_EXECUTION_HOST_ID)
    const dupPeer = makeBot('bot-dup', peerHost)
    setBotHostListing({
      hosts: [
        { hostId: LOCAL_EXECUTION_HOST_ID, state: 'live' },
        { hostId: peerHost, state: 'live' }
      ],
      updateNeeded: []
    })
    publishBots([dupLocal], { threadReplies: true, webhooks: false }, LOCAL_EXECUTION_HOST_ID)
    publishBots([dupPeer], { threadReplies: true, webhooks: false }, peerHost)
    mocks.callRuntimeRpc.mockImplementation((target: { kind: string }) =>
      Promise.resolve({ bots: target.kind === 'local' ? [dupLocal] : [dupPeer] })
    )

    openBotLink({ kind: 'new-side-chat', botId: 'bot-dup' })
    await waitOutcome({ outcome: 'failed', botId: 'bot-dup' })
    expect(mocks.toastInfo).toHaveBeenCalledTimes(1)
    expectNoSessionStart()
    expect(mocks.listeners.size).toBe(0)

    // Unreachable host.
    mocks.recordBreadcrumb.mockReset()
    mocks.toastInfo.mockReset()
    mocks.callRuntimeRpc.mockReset().mockResolvedValue({ bots: [] })
    const offlineHost: ExecutionHostId = 'runtime:offline-1'
    setBotHostListing({
      hosts: [
        { hostId: LOCAL_EXECUTION_HOST_ID, state: 'live' },
        { hostId: offlineHost, state: 'unreachable' }
      ],
      updateNeeded: []
    })
    publishBots([], { threadReplies: true, webhooks: false }, LOCAL_EXECUTION_HOST_ID)

    openBotLink({ kind: 'new-side-chat', botId: 'remote-only-bot' })
    await waitOutcome({ outcome: 'failed', botId: 'remote-only-bot' })
    expect(mocks.toastInfo).toHaveBeenCalledTimes(1)
    expectNoSessionStart()
    expect(mocks.listeners.size).toBe(0)
  })

  it('shows an error toast via botErrorMessage and logs failed when bots.session.start rejects', async () => {
    const bot = makeBot('bot-fail-1')
    publishBots([bot], { threadReplies: true, webhooks: false }, LOCAL_EXECUTION_HOST_ID)
    mocks.callRuntimeRpc.mockRejectedValue(new Error('bot_folder_not_owned'))

    openBotLink({ kind: 'new-side-chat', botId: bot.id })

    await vi.waitFor(() => {
      expect(mocks.toastError).toHaveBeenCalledTimes(1)
    })
    expect(mocks.toastError).toHaveBeenCalledWith("Couldn't verify this bot's folder.")
    expect(mocks.openBotChatTab).not.toHaveBeenCalled()
    await waitOutcome({ outcome: 'failed', botId: bot.id, error: 'bot_folder_not_owned' })
    expect(mocks.listeners.size).toBe(0)
  })

  it('cancels without starting a session if user navigates away during catalog refresh', async () => {
    const bot = makeBot('bot-refresh-cancel')
    let resolveList: ((value: { bots: Bot[] }) => void) | undefined
    mocks.callRuntimeRpc.mockImplementation((_target: unknown, method: string) =>
      method === 'bots.list'
        ? new Promise<{ bots: Bot[] }>((resolve) => {
            resolveList = resolve
          })
        : Promise.resolve({ sessionId: 'side-chat-unexpected' })
    )

    openBotLink({ kind: 'new-side-chat', botId: bot.id })
    await vi.waitFor(() => expect(resolveList).toBeDefined())

    navigateAway('folder:moved-during-refresh')
    resolveList?.({ bots: [bot] })

    await waitOutcome({ outcome: 'cancelled', botId: bot.id })
    expectNoSessionStart()
    expect(mocks.openBotChatTab).not.toHaveBeenCalled()
    expect(mocks.listeners.size).toBe(0)
  })

  it('cancels before opening tab if user navigates away during bots.session.start', async () => {
    const bot = makeBot('bot-rpc-cancel')
    publishBots([bot], { threadReplies: true, webhooks: false }, LOCAL_EXECUTION_HOST_ID)
    let resolveStart: ((value: { sessionId: string }) => void) | undefined
    mocks.callRuntimeRpc.mockImplementation(
      () =>
        new Promise<{ sessionId: string }>((resolve) => {
          resolveStart = resolve
        })
    )

    openBotLink({ kind: 'new-side-chat', botId: bot.id })
    await vi.waitFor(() => expect(resolveStart).toBeDefined())

    navigateAway('folder:moved-during-rpc')
    resolveStart?.({ sessionId: 'side-chat-stale' })

    await waitOutcome({ outcome: 'cancelled', botId: bot.id, sessionId: 'side-chat-stale' })
    expect(mocks.openBotChatTab).not.toHaveBeenCalled()
    expect(mocks.listeners.size).toBe(0)
  })

  it('suppresses error toast and logs cancelled when a superseded bots.session.start rejects', async () => {
    const bot = makeBot('bot-rpc-reject-cancel')
    publishBots([bot], { threadReplies: true, webhooks: false }, LOCAL_EXECUTION_HOST_ID)
    let rejectStart: ((error: Error) => void) | undefined
    mocks.callRuntimeRpc.mockImplementation(
      () =>
        new Promise<{ sessionId: string }>((_resolve, reject) => {
          rejectStart = reject
        })
    )

    openBotLink({ kind: 'new-side-chat', botId: bot.id })
    await vi.waitFor(() => expect(rejectStart).toBeDefined())

    navigateAway('folder:moved-before-reject')
    rejectStart?.(new Error('bot_folder_not_owned'))

    await waitOutcome({ outcome: 'cancelled', botId: bot.id })
    expect(mocks.toastError).not.toHaveBeenCalled()
    expect(mocks.openBotChatTab).not.toHaveBeenCalled()
    expect(mocks.listeners.size).toBe(0)
  })

  it('logs failed (not cancelled) when openBotChatTab stops intent on refusal or error, and cancelled on real navigation', async () => {
    const bot = makeBot('bot-tab-outcome')
    publishBots([bot], { threadReplies: true, webhooks: false }, LOCAL_EXECUTION_HOST_ID)
    mocks.callRuntimeRpc.mockResolvedValue({ sessionId: 'side-chat-refused' })

    // Home refusal / activation failure: openBotChatTab stops intent and returns false without navigation.
    mocks.openBotChatTab.mockImplementationOnce(
      (_bot: unknown, _sessionId: string, intent: { stop: () => void }) => {
        intent.stop()
        return Promise.resolve(false)
      }
    )
    openBotLink({ kind: 'new-side-chat', botId: bot.id })
    await waitOutcome({ outcome: 'failed', botId: bot.id, sessionId: 'side-chat-refused' })
    expect(mocks.listeners.size).toBe(0)

    // Activation throws after stopping intent without navigation: still toasts and logs failed.
    mocks.recordBreadcrumb.mockReset()
    mocks.openBotChatTab.mockImplementationOnce(
      (_bot: unknown, _sessionId: string, intent: { stop: () => void }) => {
        intent.stop()
        return Promise.reject(new Error('activation_failed'))
      }
    )
    openBotLink({ kind: 'new-side-chat', botId: bot.id })
    await waitOutcome({ outcome: 'failed', botId: bot.id, error: 'activation_failed' })
    expect(mocks.toastError).toHaveBeenCalledTimes(1)
    expect(mocks.listeners.size).toBe(0)

    // Genuine user navigation during openBotChatTab before intent.stop(): logs cancelled.
    mocks.recordBreadcrumb.mockReset()
    mocks.toastError.mockReset()
    mocks.openBotChatTab.mockImplementationOnce(
      (_bot: unknown, _sessionId: string, intent: { stop: () => void }) => {
        navigateAway('folder:moved-during-tab-open')
        intent.stop()
        return Promise.resolve(false)
      }
    )
    openBotLink({ kind: 'new-side-chat', botId: bot.id })
    await waitOutcome({ outcome: 'cancelled', botId: bot.id, sessionId: 'side-chat-refused' })
    expect(mocks.toastError).not.toHaveBeenCalled()
    expect(mocks.listeners.size).toBe(0)
  })

  it('cancels pending side-chat open when a newer bare bot link arrives before catalog refresh settles', async () => {
    const bot = makeBot('bot-side-superseded')
    publishBots([bot], { threadReplies: true, webhooks: false }, LOCAL_EXECUTION_HOST_ID)
    let resolveStart: ((value: { sessionId: string }) => void) | undefined
    let resolveList: ((value: { bots: Bot[] }) => void) | undefined
    mocks.callRuntimeRpc.mockImplementation((_target: unknown, method: string) => {
      if (method === 'bots.session.start') {
        return new Promise<{ sessionId: string }>((resolve) => {
          resolveStart = resolve
        })
      }
      return new Promise<{ bots: Bot[] }>((resolve) => {
        resolveList = resolve
      })
    })

    openBotLink({ kind: 'new-side-chat', botId: bot.id })
    await vi.waitFor(() => expect(resolveStart).toBeDefined())

    // Newer bare bot link is uncached and waits in refreshBots(); it must retire the side-chat intent immediately.
    openBotLink({ kind: 'home', botId: 'bot-missing-home' })
    await vi.waitFor(() => expect(resolveList).toBeDefined())

    resolveStart?.({ sessionId: 'side-chat-superseded' })
    await waitOutcome({ outcome: 'cancelled', botId: bot.id, sessionId: 'side-chat-superseded' })
    expect(mocks.openBotChatTab).not.toHaveBeenCalled()

    resolveList?.({ bots: [] })
    await vi.waitFor(() => {
      expect(mocks.recordBreadcrumb).toHaveBeenCalledWith('bot_deep_link_outcome', {
        kind: 'home',
        outcome: 'missing',
        botId: 'bot-missing-home'
      })
    })
    expect(mocks.listeners.size).toBe(0)
  })
})
