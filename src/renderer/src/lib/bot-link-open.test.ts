// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BotSchema, type Bot } from '../../../shared/bot-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { workspaceIdentityOf } from '../../../shared/window-ownership/window-claims'

type StoreSlice = {
  activeWorktreeId: string | null
  activeWorkspaceExecutionHostId: ExecutionHostId | null
  activeView: string
  groupsByWorktree: Record<string, never[]>
  activeGroupIdByWorktree: Record<string, string | undefined>
  unifiedTabsByWorktree: Record<string, never[]>
  fetchFolderWorkspaces: ReturnType<typeof vi.fn>
  setRightSidebarTab: ReturnType<typeof vi.fn>
  setRightSidebarOpen: ReturnType<typeof vi.fn>
}

const mocks = vi.hoisted(() => {
  const listeners = new Set<(state: StoreSlice, prev: StoreSlice) => void>()
  const fetchFolderWorkspaces = vi.fn().mockResolvedValue(undefined)
  const setRightSidebarTab = vi.fn()
  const setRightSidebarOpen = vi.fn()
  let state: StoreSlice = {
    activeWorktreeId: 'folder:other',
    activeWorkspaceExecutionHostId: 'local',
    activeView: 'terminal',
    groupsByWorktree: {},
    activeGroupIdByWorktree: {},
    unifiedTabsByWorktree: {},
    fetchFolderWorkspaces,
    setRightSidebarTab,
    setRightSidebarOpen
  }
  const updateState = (patch: Partial<StoreSlice>): void => {
    const prev = state
    state = { ...state, ...patch }
    listeners.forEach((listener) => listener(state, prev))
  }
  return {
    listeners,
    getState: () => state,
    updateState,
    resetState: () => {
      listeners.clear()
      state = {
        activeWorktreeId: 'folder:other',
        activeWorkspaceExecutionHostId: 'local',
        activeView: 'terminal',
        groupsByWorktree: {},
        activeGroupIdByWorktree: {},
        unifiedTabsByWorktree: {},
        fetchFolderWorkspaces,
        setRightSidebarTab,
        setRightSidebarOpen
      }
    },
    fetchFolderWorkspaces,
    setRightSidebarTab,
    setRightSidebarOpen,
    callRuntimeRpc: vi.fn(),
    openBotHome: vi.fn(),
    openBotHomeTab: vi.fn(),
    toastInfo: vi.fn()
  }
})

vi.mock('sonner', () => ({ toast: { info: mocks.toastInfo, error: vi.fn(), success: vi.fn() } }))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: mocks.callRuntimeRpc }))
vi.mock('@/store', () => ({
  useAppStore: {
    getState: () => mocks.getState(),
    subscribe: (listener: (state: StoreSlice, prev: StoreSlice) => void) => {
      mocks.listeners.add(listener)
      return () => mocks.listeners.delete(listener)
    }
  }
}))
vi.mock('./bot-home-open', () => ({
  openBotHome: mocks.openBotHome,
  openBotHomeTab: mocks.openBotHomeTab,
  openBotChat: vi.fn(),
  openBotHomeTabById: vi.fn(),
  openBotWorkspace: vi.fn()
}))

import { hasPendingBotItemOpenRequest } from '@/components/bots/items/bot-item-open'
import { cancelPendingBotThreadOpen } from './agent-session/open/bot-thread-open-lifecycle'
import { publishBots, setBotHostListing } from './bot-catalog-snapshot'
import { openBotLinkHome, openBotLinkItem } from './bot-link-open'
import { setWindowOwnershipSnapshot } from './workspace/ownership/window-ownership-client'

function makeBot(id: string): Bot {
  return BotSchema.parse({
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
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

const pendingCleanup: (() => void)[] = []

beforeEach(() => {
  cancelPendingBotThreadOpen()
  mocks.resetState()
  mocks.callRuntimeRpc.mockReset()
  mocks.fetchFolderWorkspaces.mockReset().mockResolvedValue(undefined)
  mocks.setRightSidebarTab.mockReset()
  mocks.setRightSidebarOpen.mockReset()
  mocks.openBotHome.mockReset().mockImplementation((bot: Bot) => {
    mocks.updateState({
      activeWorktreeId: `folder:${bot.folderWorkspaceId}`,
      activeWorkspaceExecutionHostId: bot.hostId,
      activeView: 'terminal'
    })
    return true
  })
  mocks.openBotHomeTab.mockReset().mockResolvedValue(true)
  mocks.toastInfo.mockReset()
  setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} }, { hydrated: true })
  setBotHostListing({
    hosts: [{ hostId: LOCAL_EXECUTION_HOST_ID, state: 'live' }],
    updateNeeded: []
  })
  publishBots([], { threadReplies: true, webhooks: false }, LOCAL_EXECUTION_HOST_ID)
})

afterEach(() => {
  cancelPendingBotThreadOpen()
  while (pendingCleanup.length > 0) {
    pendingCleanup.pop()?.()
  }
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('bot deep-link open reliability', () => {
  it('opens a cached local bot item and home immediately even when a paired peer is stalled', async () => {
    const peerHost: ExecutionHostId = 'runtime:peer-stalled-1'
    const localBot = makeBot('bot-local-1')
    setBotHostListing({
      hosts: [
        { hostId: LOCAL_EXECUTION_HOST_ID, state: 'live' },
        { hostId: peerHost, state: 'live' }
      ],
      updateNeeded: []
    })
    publishBots([localBot], { threadReplies: true, webhooks: false }, LOCAL_EXECUTION_HOST_ID)

    const stalledPeerList = deferred<{ bots: Bot[] }>()
    pendingCleanup.push(() => stalledPeerList.resolve({ bots: [] }))

    mocks.callRuntimeRpc.mockImplementation(
      (target: { kind: string; environmentId?: string }, method: string) => {
        if (method === 'bots.list' && target.kind === 'environment') {
          return stalledPeerList.promise
        }
        if (method === 'bots.items.owner.show') {
          return Promise.resolve({
            item: { uid: 'uid-42', number: 42, owner: { botId: localBot.id } }
          })
        }
        return Promise.resolve({ bots: [localBot] })
      }
    )

    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {})

    await openBotLinkItem(localBot.id, 42)

    expect(mocks.callRuntimeRpc).not.toHaveBeenCalledWith(
      expect.anything(),
      'bots.list',
      expect.anything(),
      expect.anything()
    )
    expect(mocks.openBotHome).toHaveBeenCalledWith(expect.objectContaining({ id: localBot.id }))
    expect(mocks.setRightSidebarTab).toHaveBeenCalledWith('bot-activity')
    expect(mocks.setRightSidebarOpen).toHaveBeenCalledWith(true)
    expect(hasPendingBotItemOpenRequest({ hostId: LOCAL_EXECUTION_HOST_ID, id: localBot.id })).toBe(
      true
    )
    expect(infoSpy).toHaveBeenCalledWith('[bot-deep-link] outcome', {
      kind: 'bot-item',
      outcome: 'opened',
      botId: localBot.id,
      botItem: 42
    })

    await openBotLinkHome(localBot.id, null)
    expect(mocks.openBotHomeTab).toHaveBeenCalledWith(expect.objectContaining({ id: localBot.id }))
    expect(mocks.callRuntimeRpc).not.toHaveBeenCalledWith(
      expect.anything(),
      'bots.list',
      expect.anything(),
      expect.anything()
    )
    expect(infoSpy).toHaveBeenCalledWith('[bot-deep-link] outcome', {
      kind: 'home',
      outcome: 'opened',
      botId: localBot.id
    })
  })

  it('refreshes on cache miss and shows the existing missing toast when the bot is not found', async () => {
    mocks.callRuntimeRpc.mockResolvedValue({ bots: [] })
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {})

    await openBotLinkItem('bot-missing-99', 7)

    expect(mocks.callRuntimeRpc).toHaveBeenCalledWith(
      { kind: 'local' },
      'bots.list',
      undefined,
      expect.any(Object)
    )
    expect(mocks.toastInfo).toHaveBeenCalledWith(
      "This work is tracked in its owner's Orca. Only the agent's owner can open it."
    )
    expect(infoSpy).toHaveBeenCalledWith('[bot-deep-link] outcome', {
      kind: 'bot-item',
      outcome: 'missing',
      botId: 'bot-missing-99',
      botItem: 7
    })
  })

  it('supersedes a stuck open on re-click of the same link and opens immediately', async () => {
    const localBot = makeBot('bot-reclick-1')
    publishBots([localBot], { threadReplies: true, webhooks: false }, LOCAL_EXECUTION_HOST_ID)

    const stuckShow = deferred<{
      item: { uid: string; number: number; owner: { botId: string } }
    }>()
    pendingCleanup.push(() =>
      stuckShow.resolve({ item: { uid: 'uid-99', number: 99, owner: { botId: localBot.id } } })
    )

    let showCalls = 0
    mocks.callRuntimeRpc.mockImplementation((_target: unknown, method: string) => {
      if (method === 'bots.items.owner.show') {
        showCalls += 1
        return showCalls === 1
          ? stuckShow.promise
          : Promise.resolve({ item: { uid: 'uid-99', number: 99, owner: { botId: localBot.id } } })
      }
      return Promise.resolve({ bots: [localBot] })
    })

    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {})

    const first = openBotLinkItem(localBot.id, 99)
    await vi.waitFor(() => expect(showCalls).toBe(1))

    // Re-click same link while first open is stuck: supersedes instead of returning the stuck promise.
    await openBotLinkItem(localBot.id, 99)

    expect(showCalls).toBe(2)
    expect(mocks.openBotHome).toHaveBeenCalledTimes(1)
    expect(mocks.setRightSidebarTab).toHaveBeenCalledWith('bot-activity')
    expect(infoSpy).toHaveBeenCalledWith('[bot-deep-link] outcome', {
      kind: 'bot-item',
      outcome: 'opened',
      botId: localBot.id,
      botItem: 99
    })

    // First stuck request settles later -> cancelled cleanly without opening again.
    stuckShow.resolve({ item: { uid: 'uid-99', number: 99, owner: { botId: localBot.id } } })
    await first
    expect(mocks.openBotHome).toHaveBeenCalledTimes(1)
    expect(infoSpy).toHaveBeenCalledWith('[bot-deep-link] outcome', {
      kind: 'bot-item',
      outcome: 'cancelled',
      botId: localBot.id,
      botItem: 99
    })
  })

  it('cancels a cache-miss refresh when the user switches views before it finishes', async () => {
    const peerHost: ExecutionHostId = 'runtime:peer-slow-2'
    const lateBot = makeBot('bot-late-77')
    setBotHostListing({
      hosts: [
        { hostId: LOCAL_EXECUTION_HOST_ID, state: 'live' },
        { hostId: peerHost, state: 'live' }
      ],
      updateNeeded: []
    })

    const slowPeerList = deferred<{ bots: Bot[] }>()
    pendingCleanup.push(() => slowPeerList.resolve({ bots: [] }))

    mocks.callRuntimeRpc.mockImplementation((target: { kind: string }, method: string) => {
      if (method === 'bots.list' && target.kind === 'environment') {
        return slowPeerList.promise
      }
      return Promise.resolve({ bots: [] })
    })

    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {})

    const open = openBotLinkItem(lateBot.id, 12)
    await vi.waitFor(() =>
      expect(mocks.callRuntimeRpc).toHaveBeenCalledWith(
        { kind: 'environment', environmentId: 'peer-slow-2' },
        'bots.list',
        undefined,
        expect.any(Object)
      )
    )

    mocks.updateState({ activeView: 'settings' })
    slowPeerList.resolve({ bots: [lateBot] })
    await open

    expect(mocks.openBotHome).not.toHaveBeenCalled()
    expect(mocks.toastInfo).not.toHaveBeenCalled()
    expect(infoSpy).toHaveBeenCalledWith('[bot-deep-link] outcome', {
      kind: 'bot-item',
      outcome: 'cancelled',
      botId: lateBot.id,
      botItem: 12
    })
  })

  it('handles ok === false from routeBotOpen by warning, falling back, and logging failed', async () => {
    const localBot = makeBot('bot-routed-1')
    publishBots([localBot], { threadReplies: true, webhooks: false }, LOCAL_EXECUTION_HOST_ID)
    setWindowOwnershipSnapshot(
      {
        claims: [],
        ownerByWorkspace: {
          [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, `folder:${localBot.folderWorkspaceId}`)]:
            'secondary-1'
        }
      },
      { hydrated: true }
    )

    const openBot = vi.fn().mockResolvedValue({ ok: false })
    const select = vi.fn().mockResolvedValue({ ok: true })
    vi.stubGlobal('window', { api: { ownership: { openBot, select } } })
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    await openBotLinkItem(localBot.id, 5)
    await vi.waitFor(() => expect(warnSpy).toHaveBeenCalledTimes(2))

    expect(openBot).toHaveBeenCalledWith({
      hostId: LOCAL_EXECUTION_HOST_ID,
      homeWorkspaceKey: `folder:${localBot.folderWorkspaceId}`,
      botId: localBot.id,
      target: { kind: 'itemNumber', number: 5 }
    })
    expect(select).toHaveBeenCalled()
    expect(warnSpy).toHaveBeenCalledWith(
      '[ownership] Failed to route bot open to owner window:',
      expect.objectContaining({
        botId: localBot.id,
        targetKind: 'itemNumber',
        reason: 'owner_rejected'
      })
    )
    expect(warnSpy).toHaveBeenCalledWith('[bot-deep-link] outcome', {
      kind: 'bot-item',
      outcome: 'failed',
      botId: localBot.id,
      botItem: 5
    })
  })
})
