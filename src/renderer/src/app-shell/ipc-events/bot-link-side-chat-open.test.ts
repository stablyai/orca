// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BotSchema, type Bot } from '../../../../shared/bot-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'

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

beforeEach(() => {
  cancelPendingBotThreadOpen()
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
  })

  it('logs missing, ambiguous, and unreachable outcomes without calling bots.session.start', async () => {
    // Missing bot (after refresh returns empty).
    mocks.callRuntimeRpc.mockResolvedValue({ bots: [] })
    openBotLink({ kind: 'new-side-chat', botId: 'unknown-bot' })
    await vi.waitFor(() => {
      expect(mocks.recordBreadcrumb).toHaveBeenCalledWith('bot_deep_link_outcome', {
        kind: 'new-side-chat',
        outcome: 'missing',
        botId: 'unknown-bot'
      })
    })
    expect(mocks.callRuntimeRpc).not.toHaveBeenCalledWith(
      expect.anything(),
      'bots.session.start',
      expect.anything()
    )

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
    await vi.waitFor(() => {
      expect(mocks.recordBreadcrumb).toHaveBeenCalledWith('bot_deep_link_outcome', {
        kind: 'new-side-chat',
        outcome: 'failed',
        botId: 'bot-dup'
      })
    })
    expect(mocks.toastInfo).toHaveBeenCalledTimes(1)
    expect(mocks.callRuntimeRpc).not.toHaveBeenCalledWith(
      expect.anything(),
      'bots.session.start',
      expect.anything()
    )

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
    await vi.waitFor(() => {
      expect(mocks.recordBreadcrumb).toHaveBeenCalledWith('bot_deep_link_outcome', {
        kind: 'new-side-chat',
        outcome: 'failed',
        botId: 'remote-only-bot'
      })
    })
    expect(mocks.toastInfo).toHaveBeenCalledTimes(1)
    expect(mocks.callRuntimeRpc).not.toHaveBeenCalledWith(
      expect.anything(),
      'bots.session.start',
      expect.anything()
    )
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
    expect(mocks.recordBreadcrumb).toHaveBeenCalledWith('bot_deep_link_outcome', {
      kind: 'new-side-chat',
      outcome: 'failed',
      botId: bot.id,
      error: 'bot_folder_not_owned'
    })
  })
})
