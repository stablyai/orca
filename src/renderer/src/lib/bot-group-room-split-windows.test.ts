// @vitest-environment happy-dom
// A group room whose tab, or whose whole home, another desktop window holds, from the window that
// opens it. Main's answers here are the ones group-room-tab-windows.test.ts gets from the real main.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import type { BotGroup } from '../../../shared/bots/bot-group'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import type { BotOpenRequest } from '../../../shared/window-ownership/bot-open-request'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type WindowOwnershipSnapshot
} from '../../../shared/window-ownership/window-claims'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { applyBotOpenRequest } from '@/runtime/window-ownership/bot-open-routing-listener'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import { openBotGroupMemberRoom } from './agent-session/open/open-bot-group-member-room'
import { BotGroupRoomUnavailableError, openBotGroup, openBotGroupRoom } from './bot-group-catalog'
import { publishBotGroups } from './bot-group-catalog-snapshot'
import { setWindowOwnershipSnapshot } from './workspace/ownership/window-ownership-client'

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))

const HOST = LOCAL_EXECUTION_HOST_ID
const FOLDER_ID = 'room-home'
const WS = folderWorkspaceKey(FOLDER_ID)
const WS_ID = workspaceIdentityOf(HOST, WS)
const HOME_WINDOW = 'home-window'
const TAB_WINDOW = 'tab-window'
const ROOM_TAB = 'room-tab'
const group: BotGroup = {
  id: 'group-1',
  name: 'Release crew',
  hostId: HOST,
  revision: 1,
  createdAt: 1,
  folder: 'release-crew',
  folderWorkspaceId: FOLDER_ID,
  replyMode: { kind: 'mentions' },
  members: [{ botId: 'bot-1', sessionId: 'bot-group-member-1' }],
  threads: [
    {
      id: 'bot-group-thread-1',
      createdAt: 2,
      title: 'Notes',
      members: [{ botId: 'bot-1', sessionId: 'bot-group-member-2' }]
    }
  ]
}

const HOME_HERE: WindowOwnershipSnapshot = { claims: [], ownerByWorkspace: {} }
const HOME_ELSEWHERE: WindowOwnershipSnapshot = {
  claims: [
    {
      windowKey: HOME_WINDOW,
      claims: [{ kind: 'workspace', hostId: HOST, workspaceKey: WS }]
    }
  ],
  ownerByWorkspace: { [WS_ID]: HOME_WINDOW }
}
const ROOM_IN_TAB_WINDOW = { [WS_ID]: [{ windowKey: TAB_WINDOW, tabIds: [ROOM_TAB] }] }

const select = vi.fn(async () => ({ ok: true }))
const openBot = vi.fn(async () => ({ ok: true }))
/** Main's `layout.apply`: another window already shows the room. */
const applyLayout = vi.fn(async () => ({ ok: true, result: { tabId: ROOM_TAB } }))

/** This window's store holds only what main sends it: a terminal, and the room where it draws it. */
function openWindow(options: {
  snapshot: WindowOwnershipSnapshot
  key?: string
  kind?: 'main' | 'workspace' | 'tab'
  drawsRoom?: string
}) {
  const { snapshot, key = MAIN_WINDOW_KEY, kind = 'main', drawsRoom } = options
  Object.assign(window, {
    api: {
      ownership: { windowKey: key, windowKind: kind, select, openBot },
      runtime: {
        call: async ({ method }: { method: string }) => ({
          id: 'rpc',
          ok: true,
          result:
            method === 'layout.apply'
              ? await applyLayout()
              : method === 'bots.groups.list'
                ? { groups: [group] }
                : {}
        })
      }
    }
  })
  setWindowOwnershipSnapshot(snapshot, { hydrated: true })
  const tabs = [
    { id: 'terminal-tab', entityId: 'terminal-tab', contentType: 'terminal' as const },
    ...(drawsRoom ? [{ id: ROOM_TAB, entityId: drawsRoom, contentType: 'room' as const }] : [])
  ]
  useAppStore.setState({
    fetchFolderWorkspaces: async () => {},
    folderWorkspaces: [makeFolderWorkspace({ id: FOLDER_ID })],
    tabsByWorktree: { [WS]: [makeTab({ id: 'terminal-tab', worktreeId: WS })] },
    unifiedTabsByWorktree: {
      [WS]: tabs.map((tab, index) => ({
        ...tab,
        groupId: 'pane-group',
        worktreeId: WS,
        label: tab.id,
        customLabel: null,
        color: null,
        sortOrder: index,
        createdAt: 1
      }))
    },
    groupsByWorktree: {
      [WS]: [
        {
          id: 'pane-group',
          worktreeId: WS,
          activeTabId: 'terminal-tab',
          tabOrder: tabs.map((tab) => tab.id)
        }
      ]
    },
    activeGroupIdByWorktree: { [WS]: 'pane-group' }
  })
}

const activeTabId = () => useAppStore.getState().groupsByWorktree[WS]![0]!.activeTabId
const roomTabIds = () =>
  useAppStore
    .getState()
    .unifiedTabsByWorktree[WS]!.filter((tab) => tab.contentType === 'room')
    .map((tab) => tab.id)
const openMember = (sessionId: string, unavailable = vi.fn()) =>
  openBotGroupMemberRoom({ structuredSession: { sessionId, workspaceId: WS } }, HOST, {
    current: () => true,
    retry: async () => {},
    feedback: { unavailable, gone: vi.fn(), hostCannotOpen: vi.fn() }
  })
const requestFor = (roomId: string): BotOpenRequest => ({
  hostId: HOST,
  homeWorkspaceKey: WS,
  botId: group.id,
  target: { kind: 'groupRoom', roomId }
})

const initial = useAppStore.getState()
beforeEach(() => {
  vi.clearAllMocks()
  publishBotGroups([group], HOST)
})
afterEach(() => {
  useAppStore.setState(initial, true)
  setWindowOwnershipSnapshot(HOME_HERE, { hydrated: false })
})

const ways = [
  { way: 'the list, the original room', roomId: group.id, open: () => openBotGroup(group) },
  {
    way: 'the list, a thread',
    roomId: 'bot-group-thread-1',
    open: () => openBotGroup(group, 'bot-group-thread-1')
  },
  {
    way: 'a member chat, the original room',
    roomId: group.id,
    open: () => openMember('bot-group-member-1')
  },
  {
    way: 'a member chat, a thread',
    roomId: 'bot-group-thread-1',
    open: () => openMember('bot-group-member-2')
  }
]

describe.each(ways)('opening from $way', ({ roomId, open }) => {
  it.each([
    { knows: 'knows', splitByWorkspace: ROOM_IN_TAB_WINDOW },
    { knows: 'does not know yet', splitByWorkspace: undefined }
  ])(
    'M1: selects the room tab in the window showing it, when this window $knows',
    async ({ splitByWorkspace }) => {
      openWindow({ snapshot: { ...HOME_HERE, splitByWorkspace } })
      const setActiveTabType = vi.fn()
      useAppStore.setState({ setActiveTabType })

      await open()

      await vi.waitFor(() =>
        expect(select).toHaveBeenCalledExactlyOnceWith(
          { hostId: HOST, workspaceKey: WS },
          { focus: true, tabId: ROOM_TAB }
        )
      )
      expect(openBot).not.toHaveBeenCalled()
      // This window keeps what it had in front.
      expect(roomTabIds()).toEqual([])
      expect(activeTabId()).toBe('terminal-tab')
      expect(setActiveTabType).not.toHaveBeenCalledWith('agent-session', WS)
      expect(toast.error).not.toHaveBeenCalled()
    }
  )

  it('M2: hands the room to the window holding its home', async () => {
    openWindow({ snapshot: HOME_ELSEWHERE })

    await open()

    expect(openBot).toHaveBeenCalledExactlyOnceWith(requestFor(roomId))
    expect(applyLayout).not.toHaveBeenCalled()
    expect(select).not.toHaveBeenCalled()
  })

  it('opens in place in a tab window drawing the room, whoever holds its home', async () => {
    openWindow({
      key: TAB_WINDOW,
      kind: 'tab',
      drawsRoom: roomId,
      snapshot: {
        claims: [
          ...HOME_ELSEWHERE.claims,
          {
            windowKey: TAB_WINDOW,
            claims: [{ kind: 'group', hostId: HOST, workspaceKey: WS, groupId: 'pane-group' }]
          }
        ],
        ownerByWorkspace: HOME_ELSEWHERE.ownerByWorkspace,
        splitByWorkspace: ROOM_IN_TAB_WINDOW
      }
    })

    await open()

    expect(activeTabId()).toBe(ROOM_TAB)
    expect(openBot).not.toHaveBeenCalled()
    expect(select).not.toHaveBeenCalled()
  })
})

describe('the window main hands a room to', () => {
  it('opens it without sending it back while its ownership snapshot is behind', async () => {
    openWindow({
      key: 'other-window',
      kind: 'workspace',
      snapshot: HOME_ELSEWHERE,
      drawsRoom: 'bot-group-thread-1'
    })

    await applyBotOpenRequest(requestFor('bot-group-thread-1'))

    expect(openBot).not.toHaveBeenCalled()
    expect(select).not.toHaveBeenCalled()
    expect(activeTabId()).toBe(ROOM_TAB)
  })

  it('selects the room tab in the third window showing it', async () => {
    openWindow({
      key: HOME_WINDOW,
      kind: 'workspace',
      snapshot: { ...HOME_ELSEWHERE, splitByWorkspace: ROOM_IN_TAB_WINDOW }
    })

    await applyBotOpenRequest(requestFor(group.id))

    expect(openBot).not.toHaveBeenCalled()
    expect(select).toHaveBeenCalledExactlyOnceWith(
      { hostId: HOST, workspaceKey: WS },
      { focus: true, tabId: ROOM_TAB }
    )
  })

  it('says so when the home does not open there', async () => {
    openWindow({ key: HOME_WINDOW, kind: 'workspace', snapshot: HOME_ELSEWHERE })
    useAppStore.setState({ folderWorkspaces: [] })

    await applyBotOpenRequest(requestFor(group.id))

    expect(toast.error).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(group.name))
  })
})

describe('when the window holding the home cannot take the room', () => {
  it.each([
    { how: 'refuses', answer: async () => ({ ok: false }) },
    {
      how: 'fails',
      answer: async () => {
        throw new Error('no window')
      }
    }
  ])('M2: main $how, and the opener has an error to show', async ({ answer }) => {
    openWindow({ snapshot: HOME_ELSEWHERE })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    openBot.mockImplementationOnce(answer)

    const failed = await openBotGroupRoom(group, group.id, group.name).catch(
      (error: unknown) => error
    )

    expect(failed).toBeInstanceOf(BotGroupRoomUnavailableError)
    expect(failed).toMatchObject({
      message: expect.stringContaining(group.name),
      userNotified: false
    })
    expect(select).not.toHaveBeenCalled()
  })

  it('M2: a member chat says so once', async () => {
    openWindow({ snapshot: HOME_ELSEWHERE })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    openBot.mockImplementation(async () => ({ ok: false }))
    const unavailable = vi.fn()

    expect(await openMember('bot-group-member-1', unavailable)).toBe('unavailable')

    expect(unavailable).toHaveBeenCalledExactlyOnceWith(
      undefined,
      expect.objectContaining({ message: expect.stringContaining(group.name) })
    )
    openBot.mockImplementation(async () => ({ ok: true }))
  })
})
