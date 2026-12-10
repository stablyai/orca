// @vitest-environment happy-dom
import React, { useRef } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import { parseWorkspaceSession } from '../../../../shared/workspace-session/workspace-session-schema'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import type { PaletteExtraSource } from '@/components/cmd-j/palette-extra-results'
import { registerNativeChatComposerReclaim } from '@/components/native-chat/composer/focus/native-chat-composer-focus-intent'
import { publishBots, setBotHostListing } from '@/lib/bot-catalog-snapshot'
import { publishBotGroups } from '@/lib/bot-group-catalog-snapshot'
import {
  BotGroupRoomUnavailableError,
  openBotGroup,
  openBotGroupRoom
} from '@/lib/bot-group-catalog'
import { openBotGroupMemberRoom } from '@/lib/agent-session/open/open-bot-group-member-room'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { makeTabGroup, makeUnifiedTab } from '@/store/slices/tabs/tab-group.test-fixture'

const mocks = vi.hoisted(() => ({
  rpc: vi.fn<(host: unknown, method: string, params?: unknown) => Promise<unknown>>(),
  toastError: vi.fn()
}))

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (host: unknown, method: string, params?: unknown) =>
    mocks.rpc(host, method, params)
}))
vi.mock('sonner', () => ({ toast: { error: mocks.toastError } }))

import { BotGroupMembersDialog } from './BotGroupMembersDialog'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { roomTabOf } from './bot-palette-open-focus'
import { useBotPaletteSource } from './bot-palette-source'
import { useBotSidebarSearch, type BotSidebarSearchState } from './use-bot-sidebar-search'

const BOT_ALPHA_HOME = 'bot-alpha-home'
const BOT_BETA_HOME = 'bot-beta-home'
const GROUP_G_HOME = 'group-g-home'
const GROUP_H_HOME = 'group-h-home'
const GROUP_NEW_HOME = 'group-new-home'

const BOT_ALPHA_KEY = folderWorkspaceKey(BOT_ALPHA_HOME)
const GROUP_G_KEY = folderWorkspaceKey(GROUP_G_HOME)
const GROUP_H_KEY = folderWorkspaceKey(GROUP_H_HOME)
const GROUP_NEW_KEY = folderWorkspaceKey(GROUP_NEW_HOME)

const THREAD_T_ID = 'thread-t'
const THREAD_U_ID = 'thread-u'
const THREAD_V_ID = 'thread-v'
const MEMBER_MAIN_SESSION = 'bot-group-member-main-alpha'
const MEMBER_T_SESSION = 'bot-group-member-t-alpha'
const MEMBER_U_SESSION = 'bot-group-member-u-alpha'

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

const BOT_BETA: Bot = {
  ...BOT_ALPHA,
  id: 'bot-beta',
  name: 'Beta',
  folder: 'beta',
  folderWorkspaceId: BOT_BETA_HOME,
  chatSessionId: 'beta-home-chat'
}

const GROUP_G: BotGroup = {
  id: 'group-g',
  name: 'Group G',
  hostId: 'local',
  revision: 1,
  folder: 'group-g',
  folderWorkspaceId: GROUP_G_HOME,
  createdAt: 10,
  members: [
    { botId: BOT_ALPHA.id, sessionId: MEMBER_MAIN_SESSION },
    { botId: BOT_BETA.id, sessionId: 'bot-group-member-main-beta' }
  ],
  threads: [
    {
      id: THREAD_T_ID,
      title: 'Thread T',
      createdAt: 20,
      members: [{ botId: BOT_ALPHA.id, sessionId: MEMBER_T_SESSION }]
    },
    {
      id: THREAD_U_ID,
      title: 'Thread U',
      createdAt: 30,
      members: [{ botId: BOT_ALPHA.id, sessionId: MEMBER_U_SESSION }]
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

beforeEach(() => {
  mocks.rpc.mockReset()
  mocks.toastError.mockReset()
  useAppStore.setState(useAppStore.getInitialState(), true)
  setBotHostListing({ hosts: [{ hostId: 'local', state: 'live' }], updateNeeded: [] })
  publishBots([BOT_ALPHA, BOT_BETA])
  publishBotGroups([GROUP_G, GROUP_H])
  seedWorkspaces()
})

afterEach(() => {
  cleanup()
})

describe('bot group open keeps active tab and falls back to Main', () => {
  it('keeps thread T active when returning to group G from another workspace', async () => {
    const mainTab = addRoomTab(GROUP_G_KEY, GROUP_G.id, GROUP_G.name, false)
    const threadTab = addRoomTab(GROUP_G_KEY, THREAD_T_ID, 'Thread T', true)
    expect(useAppStore.getState().activeWorktreeId).toBe(BOT_ALPHA_KEY)

    await openBotGroup(GROUP_G)

    expect(useAppStore.getState().activeWorktreeId).toBe(GROUP_G_KEY)
    expect(useAppStore.getState().getActiveTab(GROUP_G_KEY)?.id).toBe(threadTab.id)
    expect(useAppStore.getState().getActiveTab(GROUP_G_KEY)?.id).not.toBe(mainTab.id)
    expect(tabCountOf(GROUP_G_KEY)).toBe(2)
  })

  it('keeps Main active when leaving on Main and returning to group G', async () => {
    const mainTab = addRoomTab(GROUP_G_KEY, GROUP_G.id, GROUP_G.name, true)
    addRoomTab(GROUP_G_KEY, THREAD_T_ID, 'Thread T', false)

    await openBotGroup(GROUP_G)

    expect(useAppStore.getState().activeWorktreeId).toBe(GROUP_G_KEY)
    expect(useAppStore.getState().getActiveTab(GROUP_G_KEY)?.id).toBe(mainTab.id)
    expect(tabCountOf(GROUP_G_KEY)).toBe(2)
  })

  it('shows MRU fallback thread U after thread T is closed', async () => {
    addRoomTab(GROUP_G_KEY, GROUP_G.id, GROUP_G.name, true)
    const threadU = addRoomTab(GROUP_G_KEY, THREAD_U_ID, 'Thread U', true)
    const threadT = addRoomTab(GROUP_G_KEY, THREAD_T_ID, 'Thread T', true)

    useAppStore.getState().closeUnifiedTab(threadT.id)
    expect(useAppStore.getState().getActiveTab(GROUP_G_KEY)?.id).toBe(threadU.id)

    await openBotGroup(GROUP_G)

    expect(useAppStore.getState().activeWorktreeId).toBe(GROUP_G_KEY)
    expect(useAppStore.getState().getActiveTab(GROUP_G_KEY)?.id).toBe(threadU.id)
    expect(tabCountOf(GROUP_G_KEY)).toBe(2)
  })

  it('preserves a non-room active tab without opening Main', async () => {
    useAppStore.getState().createTab(GROUP_G_KEY)
    const terminalTab = useAppStore.getState().getActiveTab(GROUP_G_KEY)
    expect(terminalTab?.contentType).toBe('terminal')

    await openBotGroup(GROUP_G)

    expect(useAppStore.getState().activeWorktreeId).toBe(GROUP_G_KEY)
    expect(useAppStore.getState().getActiveTab(GROUP_G_KEY)?.id).toBe(terminalTab!.id)
    expect(tabCountOf(GROUP_G_KEY)).toBe(1)
    expect(
      useAppStore
        .getState()
        .unifiedTabsByWorktree[GROUP_G_KEY]?.some(
          (tab) => tab.contentType === 'room' && tab.entityId === GROUP_G.id
        )
    ).toBe(false)
  })

  it('falls back to opening exactly one Main tab when group home has zero tabs', async () => {
    expect(tabCountOf(GROUP_G_KEY)).toBe(0)

    await openBotGroup(GROUP_G)

    const active = useAppStore.getState().getActiveTab(GROUP_G_KEY)
    expect(useAppStore.getState().activeWorktreeId).toBe(GROUP_G_KEY)
    expect(active?.contentType).toBe('room')
    expect(active?.entityId).toBe(GROUP_G.id)
    expect(tabCountOf(GROUP_G_KEY)).toBe(1)
  })

  it('remembers each group independently when switching G -> H -> G', async () => {
    addRoomTab(GROUP_G_KEY, GROUP_G.id, GROUP_G.name, false)
    const threadT = addRoomTab(GROUP_G_KEY, THREAD_T_ID, 'Thread T', true)
    addRoomTab(GROUP_H_KEY, GROUP_H.id, GROUP_H.name, false)
    const threadV = addRoomTab(GROUP_H_KEY, THREAD_V_ID, 'Thread V', true)

    await openBotGroup(GROUP_G)
    expect(useAppStore.getState().activeWorktreeId).toBe(GROUP_G_KEY)
    expect(useAppStore.getState().getActiveTab(GROUP_G_KEY)?.id).toBe(threadT.id)
    expect(tabCountOf(GROUP_G_KEY)).toBe(2)

    await openBotGroup(GROUP_H)
    expect(useAppStore.getState().activeWorktreeId).toBe(GROUP_H_KEY)
    expect(useAppStore.getState().getActiveTab(GROUP_H_KEY)?.id).toBe(threadV.id)
    expect(tabCountOf(GROUP_H_KEY)).toBe(2)

    await openBotGroup(GROUP_G)
    expect(useAppStore.getState().activeWorktreeId).toBe(GROUP_G_KEY)
    expect(useAppStore.getState().getActiveTab(GROUP_G_KEY)?.id).toBe(threadT.id)
    expect(tabCountOf(GROUP_G_KEY)).toBe(2)
  })

  it('keeps thread T without changing tab count when reopening the foreground group', async () => {
    addRoomTab(GROUP_G_KEY, GROUP_G.id, GROUP_G.name, false)
    const threadT = addRoomTab(GROUP_G_KEY, THREAD_T_ID, 'Thread T', true)
    useAppStore.setState({ activeWorktreeId: GROUP_G_KEY, activeWorkspaceKey: GROUP_G_KEY })

    await openBotGroup(GROUP_G)

    expect(useAppStore.getState().activeWorktreeId).toBe(GROUP_G_KEY)
    expect(useAppStore.getState().getActiveTab(GROUP_G_KEY)?.id).toBe(threadT.id)
    expect(tabCountOf(GROUP_G_KEY)).toBe(2)
  })

  it('opens thread U over active T and recreates U cleanly after close via openBotGroupRoom', async () => {
    addRoomTab(GROUP_G_KEY, GROUP_G.id, GROUP_G.name, false)
    addRoomTab(GROUP_G_KEY, THREAD_T_ID, 'Thread T', true)

    await expect(openBotGroupRoom(GROUP_G, THREAD_U_ID, 'Thread U')).resolves.toBe(true)
    const firstU = useAppStore.getState().getActiveTab(GROUP_G_KEY)
    expect(firstU?.contentType).toBe('room')
    expect(firstU?.entityId).toBe(THREAD_U_ID)
    expect(tabCountOf(GROUP_G_KEY)).toBe(3)

    useAppStore.getState().closeUnifiedTab(firstU!.id)
    expect(tabCountOf(GROUP_G_KEY)).toBe(2)

    await expect(openBotGroupRoom(GROUP_G, THREAD_U_ID, 'Thread U')).resolves.toBe(true)
    const reopenedU = useAppStore.getState().getActiveTab(GROUP_G_KEY)
    expect(reopenedU?.contentType).toBe('room')
    expect(reopenedU?.entityId).toBe(THREAD_U_ID)
    expect(tabCountOf(GROUP_G_KEY)).toBe(3)
    expect(
      useAppStore
        .getState()
        .unifiedTabsByWorktree[GROUP_G_KEY]?.filter((tab) => tab.entityId === THREAD_U_ID).length
    ).toBe(1)
  })

  it('opens Main as its sole tab when creating a new group', async () => {
    const createdGroup: BotGroup = {
      id: 'group-new',
      name: 'New Room',
      hostId: 'local',
      revision: 1,
      folder: 'group-new',
      folderWorkspaceId: GROUP_NEW_HOME,
      createdAt: 40,
      members: [
        { botId: BOT_ALPHA.id, sessionId: 'bot-group-member-new-alpha' },
        { botId: BOT_BETA.id, sessionId: 'bot-group-member-new-beta' }
      ],
      replyMode: { kind: 'mentions' }
    }
    mocks.rpc.mockImplementation(async (_host, method) => {
      if (method === 'bots.groups.create') {
        return { group: createdGroup }
      }
      if (method === 'bots.groups.list') {
        return { groups: [GROUP_G, GROUP_H, createdGroup] }
      }
      return {}
    })
    useAppStore.setState({
      fetchFolderWorkspaces: async () => {
        useAppStore.setState((state) => ({
          folderWorkspaces: state.folderWorkspaces.some((ws) => ws.id === GROUP_NEW_HOME)
            ? state.folderWorkspaces
            : [...state.folderWorkspaces, makeHome(GROUP_NEW_HOME, 'New Room')]
        }))
      }
    })

    const onClose = vi.fn()
    render(
      <ConfirmationDialogProvider>
        <BotGroupMembersDialog onClose={onClose} />
      </ConfirmationDialogProvider>
    )

    fireEvent.change(screen.getByPlaceholderText('Name your group'), {
      target: { value: 'New Room' }
    })
    fireEvent.click(screen.getByRole('checkbox', { name: /Alpha/i }))
    fireEvent.click(screen.getByRole('checkbox', { name: /Beta/i }))
    fireEvent.click(screen.getByRole('button', { name: 'Create' }))

    await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
    await waitFor(() => expect(useAppStore.getState().activeWorktreeId).toBe(GROUP_NEW_KEY))

    const active = useAppStore.getState().getActiveTab(GROUP_NEW_KEY)
    expect(active?.contentType).toBe('room')
    expect(active?.entityId).toBe(createdGroup.id)
    expect(tabCountOf(GROUP_NEW_KEY)).toBe(1)
  })

  it('activates Main via openBotGroupRoom even when thread T is active', async () => {
    const mainTab = addRoomTab(GROUP_G_KEY, GROUP_G.id, GROUP_G.name, false)
    addRoomTab(GROUP_G_KEY, THREAD_T_ID, 'Thread T', true)

    await expect(openBotGroupRoom(GROUP_G, GROUP_G.id, GROUP_G.name)).resolves.toBe(true)

    expect(useAppStore.getState().activeWorktreeId).toBe(GROUP_G_KEY)
    expect(useAppStore.getState().getActiveTab(GROUP_G_KEY)?.id).toBe(mainTab.id)
    expect(tabCountOf(GROUP_G_KEY)).toBe(2)
  })

  it('returns to thread T when selecting group G from sidebar search', async () => {
    addRoomTab(GROUP_G_KEY, GROUP_G.id, GROUP_G.name, false)
    const threadT = addRoomTab(GROUP_G_KEY, THREAD_T_ID, 'Thread T', true)
    const groupHome = makeHome(GROUP_G_HOME, 'Group G')

    let searchApi!: BotSidebarSearchState
    const onOpenBot = vi.fn()
    function Harness(): React.JSX.Element {
      const listRef = useRef<HTMLDivElement>(null)
      searchApi = useBotSidebarSearch({
        listRef,
        savedEntries: [
          { kind: 'bot', id: `local:${BOT_ALPHA.id}`, home: { id: BOT_ALPHA_HOME } },
          { kind: 'group', id: `local:${GROUP_G.id}` }
        ],
        onOpenBot
      })
      return <div ref={listRef} />
    }
    render(<Harness />)

    searchApi.select({
      kind: 'group',
      id: `local:${GROUP_G.id}`,
      group: GROUP_G,
      home: groupHome
    })

    await waitFor(() => expect(onOpenBot).toHaveBeenCalledOnce())
    expect(useAppStore.getState().activeWorktreeId).toBe(GROUP_G_KEY)
    expect(useAppStore.getState().getActiveTab(GROUP_G_KEY)?.id).toBe(threadT.id)
    expect(tabCountOf(GROUP_G_KEY)).toBe(2)
  })

  it('focuses active thread T composer in Cmd+J and leaves a non-room active tab untouched', async () => {
    const mainTab = addRoomTab(GROUP_G_KEY, GROUP_G.id, GROUP_G.name, false)
    const threadT = addRoomTab(GROUP_G_KEY, THREAD_T_ID, 'Thread T', true)

    let source: PaletteExtraSource | null = null
    function PaletteHarness(): null {
      source = useBotPaletteSource({ query: '', visible: true })
      return null
    }
    render(<PaletteHarness />)

    const mainReclaim = vi.fn()
    const threadReclaim = vi.fn()
    const unregisterMain = registerNativeChatComposerReclaim(mainTab.id, mainReclaim, null)
    const unregisterThread = registerNativeChatComposerReclaim(threadT.id, threadReclaim, null)
    try {
      const groupResult = source!.results.find((item) => item.title === GROUP_G.name)
      expect(groupResult).toBeDefined()
      groupResult!.onSelect()

      await waitFor(() => expect(useAppStore.getState().activeWorktreeId).toBe(GROUP_G_KEY))
      await waitFor(() => expect(threadReclaim).toHaveBeenCalled())

      expect(useAppStore.getState().getActiveTab(GROUP_G_KEY)?.id).toBe(threadT.id)
      expect(roomTabOf(GROUP_G)).toBe(threadT.id)
      expect(tabCountOf(GROUP_G_KEY)).toBe(2)
      expect(mainReclaim).not.toHaveBeenCalled()

      // Switch to a non-room tab on G's home, leave G, and reopen via Cmd+J.
      mainReclaim.mockClear()
      threadReclaim.mockClear()
      useAppStore.getState().createTab(GROUP_G_KEY)
      const terminalTab = useAppStore.getState().getActiveTab(GROUP_G_KEY)
      expect(terminalTab?.contentType).toBe('terminal')
      useAppStore.setState({ activeWorktreeId: BOT_ALPHA_KEY, activeWorkspaceKey: BOT_ALPHA_KEY })

      const groupResultAgain = source!.results.find((item) => item.title === GROUP_G.name)
      groupResultAgain!.onSelect()

      await waitFor(() => expect(useAppStore.getState().activeWorktreeId).toBe(GROUP_G_KEY))
      await Promise.resolve()

      expect(useAppStore.getState().getActiveTab(GROUP_G_KEY)?.id).toBe(terminalTab!.id)
      expect(roomTabOf(GROUP_G)).toBeNull()
      expect(tabCountOf(GROUP_G_KEY)).toBe(3)
      expect(mainReclaim).not.toHaveBeenCalled()
      expect(threadReclaim).not.toHaveBeenCalled()
    } finally {
      unregisterMain()
      unregisterThread()
    }
  })

  it('restores active thread T from a hydrated workspace session on openBotGroup', async () => {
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
      tabGroupLayouts: {
        [GROUP_G_KEY]: { type: 'leaf', groupId }
      },
      activeGroupIdByWorktree: {
        [GROUP_G_KEY]: groupId
      }
    })
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) {
      throw new Error(parsed.error)
    }

    const state = useAppStore.getState()
    state.hydrateWorkspaceSession(parsed.value)
    state.hydrateTabsSession(parsed.value)
    state.reconcileWorktreeTabModels([GROUP_G_KEY])
    // Also simulate folderWorkspaces loading lazily on first open after startup hydration.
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

    await openBotGroup(GROUP_G)

    expect(useAppStore.getState().activeWorktreeId).toBe(GROUP_G_KEY)
    expect(useAppStore.getState().getActiveTab(GROUP_G_KEY)?.id).toBe('hydrated-thread-t')
    expect(tabCountOf(GROUP_G_KEY)).toBe(2)
  })

  it('falls back to Main when a hydrated workspace session has no tabs for group G', async () => {
    const parsed = parseWorkspaceSession(getDefaultWorkspaceSession())
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) {
      throw new Error(parsed.error)
    }

    const state = useAppStore.getState()
    state.hydrateWorkspaceSession(parsed.value)
    state.hydrateTabsSession(parsed.value)
    state.reconcileWorktreeTabModels([GROUP_G_KEY])
    seedWorkspaces()

    await openBotGroup(GROUP_G)

    const active = useAppStore.getState().getActiveTab(GROUP_G_KEY)
    expect(useAppStore.getState().activeWorktreeId).toBe(GROUP_G_KEY)
    expect(active?.contentType).toBe('room')
    expect(active?.entityId).toBe(GROUP_G.id)
    expect(tabCountOf(GROUP_G_KEY)).toBe(1)
  })

  it('throws BotGroupRoomUnavailableError without opening Main elsewhere when home is unavailable', async () => {
    seedWorkspaces([makeHome(BOT_ALPHA_HOME, 'Alpha')])
    expect(tabCountOf(BOT_ALPHA_KEY)).toBe(0)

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

  it('still opens the targeted thread or Main over active thread T via openBotGroupMemberRoom', async () => {
    const mainTab = addRoomTab(GROUP_G_KEY, GROUP_G.id, GROUP_G.name, false)
    addRoomTab(GROUP_G_KEY, THREAD_T_ID, 'Thread T', true)
    const feedback = {
      activate: vi.fn(),
      tabs: () => [],
      refresh: async () => {},
      reveal: async () => 'gone' as const,
      unavailable: vi.fn(),
      gone: vi.fn(),
      hostCannotOpen: vi.fn()
    }

    const threadOutcome = await openBotGroupMemberRoom(
      { structuredSession: { sessionId: MEMBER_U_SESSION, workspaceId: GROUP_G_KEY } },
      'local',
      { current: () => true, retry: async () => {}, feedback }
    )
    expect(threadOutcome).toBe('opened')
    expect(useAppStore.getState().activeWorktreeId).toBe(GROUP_G_KEY)
    expect(useAppStore.getState().getActiveTab(GROUP_G_KEY)?.entityId).toBe(THREAD_U_ID)
    expect(tabCountOf(GROUP_G_KEY)).toBe(3)

    const mainOutcome = await openBotGroupMemberRoom(
      { structuredSession: { sessionId: MEMBER_MAIN_SESSION, workspaceId: GROUP_G_KEY } },
      'local',
      { current: () => true, retry: async () => {}, feedback }
    )
    expect(mainOutcome).toBe('opened')
    expect(useAppStore.getState().getActiveTab(GROUP_G_KEY)?.id).toBe(mainTab.id)
    expect(tabCountOf(GROUP_G_KEY)).toBe(3)
    expect(feedback.unavailable).not.toHaveBeenCalled()
  })

  it('cancels a pending standalone openBotGroupRoom when a newer openBotGroup supersedes it, while uninterrupted opens still succeed', async () => {
    const hMainTab = addRoomTab(GROUP_H_KEY, GROUP_H.id, GROUP_H.name, true)
    const deferredFetch = Promise.withResolvers<void>()
    useAppStore.setState({
      fetchFolderWorkspaces: () => deferredFetch.promise
    })

    const pendingOpen = openBotGroupRoom(GROUP_G, THREAD_T_ID, 'Thread T')

    // Known group H opens immediately without awaiting fetchFolderWorkspaces, superseding pending G.
    await openBotGroup(GROUP_H)
    expect(useAppStore.getState().activeWorktreeId).toBe(GROUP_H_KEY)
    expect(useAppStore.getState().getActiveTab(GROUP_H_KEY)?.id).toBe(hMainTab.id)

    deferredFetch.resolve()
    await expect(pendingOpen).resolves.toBe(false)
    expect(useAppStore.getState().activeWorktreeId).toBe(GROUP_H_KEY)
    expect(useAppStore.getState().getActiveTab(GROUP_H_KEY)?.id).toBe(hMainTab.id)
    expect(tabCountOf(GROUP_G_KEY)).toBe(0)

    // An uninterrupted standalone openBotGroupRoom still opens normally.
    useAppStore.setState({ fetchFolderWorkspaces: async () => {} })
    await expect(openBotGroupRoom(GROUP_G, THREAD_T_ID, 'Thread T')).resolves.toBe(true)
    expect(useAppStore.getState().activeWorktreeId).toBe(GROUP_G_KEY)
    expect(useAppStore.getState().getActiveTab(GROUP_G_KEY)?.entityId).toBe(THREAD_T_ID)
    expect(tabCountOf(GROUP_G_KEY)).toBe(1)
  })
})
