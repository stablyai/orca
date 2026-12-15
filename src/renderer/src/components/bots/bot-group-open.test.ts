import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import { parseWorkspaceSession } from '../../../../shared/workspace-session/workspace-session-schema'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { publishBots, setBotHostListing } from '@/lib/bot-catalog-snapshot'
import { publishBotGroups } from '@/lib/bot-group-catalog-snapshot'
import {
  BotGroupRoomUnavailableError,
  openBotGroup,
  openBotGroupRoom
} from '@/lib/bot-group-catalog'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { makeTabGroup, makeUnifiedTab } from '@/store/slices/tabs/tab-group.test-fixture'
import {
  drawTabsFromMain,
  type TabsDrawnFromMain
} from '@/store/slices/tabs/tabs-drawn-from-main.test-fixture'
import { roomTabOf } from './bot-palette-open-focus'

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (importOriginal) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeRpcClientWithLayoutApply(await importOriginal())
)
vi.mock('@/runtime/workspace-layout/frames/runtime-layout-client', async (importOriginal) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeLayoutClientWithTestFrames(await importOriginal())
)

const BOT_ALPHA_HOME = 'bot-alpha-home'
const GROUP_G_HOME = 'group-g-home'
const GROUP_H_HOME = 'group-h-home'

const BOT_ALPHA_KEY = folderWorkspaceKey(BOT_ALPHA_HOME)
const GROUP_G_KEY = folderWorkspaceKey(GROUP_G_HOME)
const GROUP_H_KEY = folderWorkspaceKey(GROUP_H_HOME)

const THREAD_T_ID = 'thread-t'
const THREAD_U_ID = 'thread-u'
const THREAD_V_ID = 'thread-v'

const BOT_ALPHA: Bot = {
  id: 'bot-alpha',
  name: 'Alpha',
  hostId: 'local',
  folder: 'alpha',
  folderWorkspaceId: BOT_ALPHA_HOME,
  agent: 'claude',
  avatar: null,
  paused: false,
  createdAt: 1,
  updatedAt: 1,
  notifications: { needsPermission: false, taskComplete: false, couldNotFinish: false },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: 'alpha-home-chat'
}

const GROUP_G: BotGroup = {
  id: 'group-g',
  name: 'Group G',
  hostId: 'local',
  revision: 1,
  folder: 'group-g',
  folderWorkspaceId: GROUP_G_HOME,
  createdAt: 10,
  members: [{ botId: BOT_ALPHA.id, sessionId: 'bot-group-member-main-alpha' }],
  threads: [
    {
      id: THREAD_T_ID,
      title: 'Thread T',
      createdAt: 20,
      members: [{ botId: BOT_ALPHA.id, sessionId: 'bot-group-member-t-alpha' }]
    },
    {
      id: THREAD_U_ID,
      title: 'Thread U',
      createdAt: 30,
      members: [{ botId: BOT_ALPHA.id, sessionId: 'bot-group-member-u-alpha' }]
    }
  ],
  replyMode: { kind: 'mentions' }
}

const GROUP_H: BotGroup = {
  id: 'group-h',
  name: 'Group H',
  hostId: 'local',
  revision: 1,
  folder: 'group-h',
  folderWorkspaceId: GROUP_H_HOME,
  createdAt: 15,
  members: [{ botId: BOT_ALPHA.id, sessionId: 'bot-group-member-h-main' }],
  threads: [
    {
      id: THREAD_V_ID,
      title: 'Thread V',
      createdAt: 25,
      members: [{ botId: BOT_ALPHA.id, sessionId: 'bot-group-member-h-v' }]
    }
  ],
  replyMode: { kind: 'mentions' }
}

function makeHome(id: string, name: string) {
  return makeFolderWorkspace({
    id,
    name,
    projectGroupId: 'bots',
    folderPath: `/tmp/${id}`
  })
}

function seedWorkspaces(
  homes = [
    makeHome(BOT_ALPHA_HOME, 'Alpha'),
    makeHome(GROUP_G_HOME, 'Group G'),
    makeHome(GROUP_H_HOME, 'Group H')
  ]
): void {
  useAppStore.setState({
    folderWorkspaces: homes,
    fetchFolderWorkspaces: async () => {},
    activeWorktreeId: BOT_ALPHA_KEY,
    activeWorkspaceKey: BOT_ALPHA_KEY,
    activeView: 'terminal'
  })
}

function addRoomTab(worktreeId: string, roomId: string, label: string, activate = true) {
  return useAppStore.getState().createUnifiedTab(worktreeId, 'room', {
    entityId: roomId,
    executionHostId: 'local',
    label,
    activate
  })
}

function tabCountOf(worktreeId: string): number {
  return useAppStore.getState().unifiedTabsByWorktree[worktreeId]?.length ?? 0
}

// Main owns the layout: it answers each tab open or close, then its frame draws the result.
let main: TabsDrawnFromMain | undefined

async function redrawFromMain(): Promise<void> {
  main?.close()
  main = await drawTabsFromMain(useAppStore)
}

async function openGroup(group: BotGroup): Promise<void> {
  await openBotGroup(group)
  await main!.settle()
}

async function openRoom(group: BotGroup, roomId: string, label: string): Promise<boolean> {
  const opened = await openBotGroupRoom(group, roomId, label)
  await main!.settle()
  return opened
}

async function closeTab(tabId: string): Promise<void> {
  useAppStore.getState().closeUnifiedTab(tabId)
  await main!.settle()
}

beforeEach(async () => {
  useAppStore.setState(useAppStore.getInitialState(), true)
  setBotHostListing({ hosts: [{ hostId: 'local', state: 'live' }], updateNeeded: [] })
  publishBots([BOT_ALPHA])
  publishBotGroups([GROUP_G, GROUP_H])
  seedWorkspaces()
  await redrawFromMain()
})

afterEach(() => {
  main?.close()
  main = undefined
})

describe('bot group open state machine', () => {
  it('preserves active thread, MRU fallback, or non-room tab, and falls back to Main only when empty', async () => {
    expect(tabCountOf(GROUP_G_KEY)).toBe(0)
    await openGroup(GROUP_G)
    const fallbackMain = useAppStore.getState().getActiveTab(GROUP_G_KEY)
    expect(useAppStore.getState().activeWorktreeId).toBe(GROUP_G_KEY)
    expect(fallbackMain?.contentType).toBe('room')
    expect(fallbackMain?.entityId).toBe(GROUP_G.id)
    expect(tabCountOf(GROUP_G_KEY)).toBe(1)

    // Leave on active thread T and return -> thread T stays active.
    const threadU = addRoomTab(GROUP_G_KEY, THREAD_U_ID, 'Thread U', true)
    const threadT = addRoomTab(GROUP_G_KEY, THREAD_T_ID, 'Thread T', true)
    await redrawFromMain()
    useAppStore.setState({ activeWorktreeId: BOT_ALPHA_KEY, activeWorkspaceKey: BOT_ALPHA_KEY })

    await openGroup(GROUP_G)
    expect(useAppStore.getState().getActiveTab(GROUP_G_KEY)?.id).toBe(threadT.id)
    expect(roomTabOf(GROUP_G)).toBe(threadT.id)
    expect(tabCountOf(GROUP_G_KEY)).toBe(3)

    // Closing thread T activates MRU thread U, which openBotGroup preserves.
    await closeTab(threadT.id)
    useAppStore.setState({ activeWorktreeId: BOT_ALPHA_KEY, activeWorkspaceKey: BOT_ALPHA_KEY })
    await openGroup(GROUP_G)
    expect(useAppStore.getState().getActiveTab(GROUP_G_KEY)?.id).toBe(threadU.id)
    expect(tabCountOf(GROUP_G_KEY)).toBe(2)

    // A non-room active tab is preserved without creating Main, and roomTabOf returns null.
    await closeTab(fallbackMain!.id)
    await closeTab(threadU.id)
    useAppStore.getState().createTab(GROUP_G_KEY)
    await main!.settle()
    const terminalTab = useAppStore.getState().getActiveTab(GROUP_G_KEY)
    expect(terminalTab?.contentType).toBe('terminal')
    useAppStore.setState({ activeWorktreeId: BOT_ALPHA_KEY, activeWorkspaceKey: BOT_ALPHA_KEY })

    await openGroup(GROUP_G)
    expect(useAppStore.getState().getActiveTab(GROUP_G_KEY)?.id).toBe(terminalTab!.id)
    expect(roomTabOf(GROUP_G)).toBeNull()
    expect(tabCountOf(GROUP_G_KEY)).toBe(1)
  })

  it('switches to a target thread or Main via openBotGroupRoom and recreates closed threads cleanly', async () => {
    const mainTab = addRoomTab(GROUP_G_KEY, GROUP_G.id, GROUP_G.name, false)
    addRoomTab(GROUP_G_KEY, THREAD_T_ID, 'Thread T', true)
    await redrawFromMain()

    await expect(openRoom(GROUP_G, THREAD_U_ID, 'Thread U')).resolves.toBe(true)
    const firstU = useAppStore.getState().getActiveTab(GROUP_G_KEY)
    expect(firstU?.contentType).toBe('room')
    expect(firstU?.entityId).toBe(THREAD_U_ID)
    expect(tabCountOf(GROUP_G_KEY)).toBe(3)

    await closeTab(firstU!.id)
    await expect(openRoom(GROUP_G, THREAD_U_ID, 'Thread U')).resolves.toBe(true)
    expect(
      useAppStore
        .getState()
        .unifiedTabsByWorktree[GROUP_G_KEY]?.filter((tab) => tab.entityId === THREAD_U_ID).length
    ).toBe(1)

    await expect(openRoom(GROUP_G, GROUP_G.id, GROUP_G.name)).resolves.toBe(true)
    expect(useAppStore.getState().getActiveTab(GROUP_G_KEY)?.id).toBe(mainTab.id)
    expect(tabCountOf(GROUP_G_KEY)).toBe(3)
  })

  it('restores active thread from a hydrated workspace session and falls back to Main when hydrated session is empty', async () => {
    const groupId = 'hydrated-group-1'
    const parsed = parseWorkspaceSession({
      ...getDefaultWorkspaceSession(),
      unifiedTabs: {
        [GROUP_G_KEY]: [
          makeUnifiedTab({
            id: 'hydrated-main',
            entityId: GROUP_G.id,
            worktreeId: GROUP_G_KEY,
            groupId,
            contentType: 'room',
            executionHostId: 'local',
            label: GROUP_G.name,
            sortOrder: 0,
            createdAt: 1
          }),
          makeUnifiedTab({
            id: 'hydrated-thread-t',
            entityId: THREAD_T_ID,
            worktreeId: GROUP_G_KEY,
            groupId,
            contentType: 'room',
            executionHostId: 'local',
            label: 'Thread T',
            sortOrder: 1,
            createdAt: 2
          })
        ]
      },
      tabGroups: {
        [GROUP_G_KEY]: [
          makeTabGroup({
            id: groupId,
            worktreeId: GROUP_G_KEY,
            tabOrder: ['hydrated-main', 'hydrated-thread-t'],
            activeTabId: 'hydrated-thread-t',
            recentTabIds: ['hydrated-main', 'hydrated-thread-t']
          })
        ]
      },
      tabGroupLayouts: { [GROUP_G_KEY]: { type: 'leaf', groupId } },
      activeGroupIdByWorktree: { [GROUP_G_KEY]: groupId }
    })
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) {
      throw new Error(parsed.error)
    }

    const state = useAppStore.getState()
    state.hydrateWorkspaceSession(parsed.value)
    state.hydrateTabsSession(parsed.value)
    state.reconcileWorktreeTabModel(GROUP_G_KEY)
    await redrawFromMain()
    useAppStore.setState({
      folderWorkspaces: [makeHome(BOT_ALPHA_HOME, 'Alpha')],
      fetchFolderWorkspaces: async () => {
        useAppStore.setState((current) => ({
          folderWorkspaces: [...current.folderWorkspaces, makeHome(GROUP_G_HOME, 'Group G')]
        }))
      },
      activeWorktreeId: BOT_ALPHA_KEY,
      activeWorkspaceKey: BOT_ALPHA_KEY
    })

    await openGroup(GROUP_G)
    expect(useAppStore.getState().activeWorktreeId).toBe(GROUP_G_KEY)
    expect(useAppStore.getState().getActiveTab(GROUP_G_KEY)?.id).toBe('hydrated-thread-t')
    expect(tabCountOf(GROUP_G_KEY)).toBe(2)

    // Empty hydrated session falls back to Main.
    useAppStore.setState(useAppStore.getInitialState(), true)
    const emptyParsed = parseWorkspaceSession(getDefaultWorkspaceSession())
    expect(emptyParsed.ok).toBe(true)
    if (!emptyParsed.ok) {
      throw new Error(emptyParsed.error)
    }
    const fresh = useAppStore.getState()
    fresh.hydrateWorkspaceSession(emptyParsed.value)
    fresh.hydrateTabsSession(emptyParsed.value)
    fresh.reconcileWorktreeTabModel(GROUP_G_KEY)
    seedWorkspaces()
    await redrawFromMain()

    await openGroup(GROUP_G)
    const active = useAppStore.getState().getActiveTab(GROUP_G_KEY)
    expect(active?.contentType).toBe('room')
    expect(active?.entityId).toBe(GROUP_G.id)
    expect(tabCountOf(GROUP_G_KEY)).toBe(1)
  })

  it('throws BotGroupRoomUnavailableError without corrupting active workspace or tabs when home is unavailable', async () => {
    seedWorkspaces([makeHome(BOT_ALPHA_HOME, 'Alpha')])

    await expect(openBotGroup(GROUP_G)).rejects.toThrow(BotGroupRoomUnavailableError)
    expect(useAppStore.getState().activeWorktreeId).toBe(BOT_ALPHA_KEY)
    expect(tabCountOf(BOT_ALPHA_KEY)).toBe(0)
    expect(tabCountOf(GROUP_G_KEY)).toBe(0)

    await expect(openBotGroupRoom(GROUP_G, THREAD_T_ID, 'Thread T')).rejects.toThrow(
      BotGroupRoomUnavailableError
    )
    expect(useAppStore.getState().activeWorktreeId).toBe(BOT_ALPHA_KEY)
    expect(tabCountOf(BOT_ALPHA_KEY)).toBe(0)
    expect(tabCountOf(GROUP_G_KEY)).toBe(0)
  })

  it('cancels a pending standalone openBotGroupRoom when a newer openBotGroup supersedes it, while uninterrupted opens still succeed', async () => {
    const hMainTab = addRoomTab(GROUP_H_KEY, GROUP_H.id, GROUP_H.name, true)
    await redrawFromMain()
    const deferredFetch = Promise.withResolvers<void>()
    useAppStore.setState({ fetchFolderWorkspaces: () => deferredFetch.promise })

    const pendingOpen = openBotGroupRoom(GROUP_G, THREAD_T_ID, 'Thread T')

    await openGroup(GROUP_H)
    expect(useAppStore.getState().activeWorktreeId).toBe(GROUP_H_KEY)
    expect(useAppStore.getState().getActiveTab(GROUP_H_KEY)?.id).toBe(hMainTab.id)

    deferredFetch.resolve()
    await expect(pendingOpen).resolves.toBe(false)
    expect(useAppStore.getState().activeWorktreeId).toBe(GROUP_H_KEY)
    expect(useAppStore.getState().getActiveTab(GROUP_H_KEY)?.id).toBe(hMainTab.id)
    expect(tabCountOf(GROUP_G_KEY)).toBe(0)

    useAppStore.setState({ fetchFolderWorkspaces: async () => {} })
    await expect(openRoom(GROUP_G, THREAD_T_ID, 'Thread T')).resolves.toBe(true)
    expect(useAppStore.getState().activeWorktreeId).toBe(GROUP_G_KEY)
    expect(useAppStore.getState().getActiveTab(GROUP_G_KEY)?.entityId).toBe(THREAD_T_ID)
    expect(tabCountOf(GROUP_G_KEY)).toBe(1)
  })
})
