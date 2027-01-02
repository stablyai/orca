import { runBotThreadOpen } from '@/lib/agent-session/open/bot-thread-open-lifecycle'
// @vitest-environment happy-dom
// A group room whose tab, or whose whole home, another desktop window holds, from the window that
// opens it. Main's answers here are the ones group-room-tab-windows.test.ts gets from the real main.
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { BotGroup } from '../../../shared/bots/groups/bot-group'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import type { BotOpenRequest } from '../../../shared/window-ownership/bot-open-request'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type WindowOwnershipSnapshot
} from '../../../shared/window-ownership/window-claims'
import { SESSION_TABS_PERSON_LIST_RUNTIME_CAPABILITY } from '../../../shared/remote-runtime/protocol/session-tabs-runtime-capabilities'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import {
  openAfterChatRequest,
  watchChatOpenIntent
} from '@/lib/agent-session/open/chat-open-intent'
import { openBotGroupMemberRoom } from '@/lib/agent-session/open/open-bot-group-member-room'
import { activateAndRevealFolderWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { refreshLocalRuntimeCapabilities } from '@/runtime/hosts/capabilities/local-runtime-capabilities'
import { offerTeamSharing } from '@/runtime/hosts/shared-bot-hosts/team-sharing-offered.test-fixture'
import { endTeammateView, viewTeammateWorkspace } from '@/runtime/teammate-view/teammate-view-owner'
import { applyBotOpenRequest } from '@/app-shell/window-ownership/bot-open-routing-listener'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import {
  BotGroupRoomUnavailableError,
  openBotGroup,
  openBotGroupRoom,
  startBotGroupThread
} from './bot-group-catalog'
import { publishBotGroups } from './bot-group-catalog-snapshot'
import { setWindowOwnershipSnapshot } from './workspace/ownership/window-ownership-client'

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
const SPLIT_HOME_HERE = { ...HOME_HERE, splitByWorkspace: ROOM_IN_TAB_WINDOW }

const select = vi.fn(async () => ({ ok: true }))
const openBot = vi.fn(async () => ({ ok: true }))
/** Main's `layout.apply`: another window already shows the room. */
type LayoutReply = { ok: boolean; code?: string; result?: { tabId: string } }
const applyLayout = vi.fn(async (): Promise<LayoutReply> => ({
  ok: true,
  result: { tabId: ROOM_TAB }
}))

/** This window's store holds only what main sends it: its terminals, and the room where it draws it. */
function openWindow(options: {
  snapshot: WindowOwnershipSnapshot
  key?: string
  kind?: 'main' | 'workspace' | 'tab'
  drawsRoom?: string
  terminals?: string[]
}) {
  const { snapshot, key = MAIN_WINDOW_KEY, kind = 'main', drawsRoom } = options
  const { terminals = ['terminal-tab'] } = options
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
    ...terminals.map((id) => ({ id, entityId: id, contentType: 'terminal' as const })),
    ...(drawsRoom ? [{ id: ROOM_TAB, entityId: drawsRoom, contentType: 'room' as const }] : [])
  ]
  useAppStore.setState({
    workspaceSessionReady: true,
    terminalStartupRestorationReady: true,
    fetchFolderWorkspaces: async () => {},
    folderWorkspaces: [makeFolderWorkspace({ id: FOLDER_ID })],
    tabsByWorktree: { [WS]: terminals.map((id) => makeTab({ id, worktreeId: WS })) },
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
          activeTabId: tabs[0]?.id ?? null,
          tabOrder: tabs.map((tab) => tab.id)
        }
      ]
    },
    activeGroupIdByWorktree: { [WS]: 'pane-group' }
  })
}

function drawRoomTab(roomId = group.id): void {
  const { unifiedTabsByWorktree } = useAppStore.getState()
  const tabs = unifiedTabsByWorktree[WS]!
  const drawn = { ...tabs[0]!, id: ROOM_TAB, entityId: roomId, contentType: 'room' as const }
  useAppStore.setState({ unifiedTabsByWorktree: { [WS]: [...tabs, drawn] } })
}

const activeTabId = () => useAppStore.getState().groupsByWorktree[WS]![0]!.activeTabId
const roomTabIds = () =>
  useAppStore
    .getState()
    .unifiedTabsByWorktree[WS]!.filter((tab) => tab.contentType === 'room')
    .map((tab) => tab.id)
const requestFor = (roomId?: string): BotOpenRequest => ({
  hostId: HOST,
  homeWorkspaceKey: WS,
  botId: group.id,
  target: roomId ? { kind: 'groupRoom', roomId } : { kind: 'groupRoom' }
})

/** A terminal workspace in front that is not the group's home, as a person left it. */
function standOn(folderId: string): string {
  const key = folderWorkspaceKey(folderId)
  useAppStore.setState({
    folderWorkspaces: ['before', 'picked', FOLDER_ID].map((id) => makeFolderWorkspace({ id })),
    activeView: 'terminal',
    activeWorktreeId: key,
    worktreeNavHistory: [key],
    worktreeNavHistoryIndex: 0
  })
  return key
}

const initial = useAppStore.getState()
beforeEach(() => {
  vi.clearAllMocks()
  publishBotGroups([group], HOST)
})
afterEach(() => {
  useAppStore.setState(initial, true)
  setWindowOwnershipSnapshot(HOME_HERE, { hydrated: false })
})

describe('opening a room', () => {
  it('M1: selects the room tab in the window showing it, unknown to this window', async () => {
    openWindow({ snapshot: SPLIT_HOME_HERE })

    await openBotGroup(group)

    expect(select).toHaveBeenCalledExactlyOnceWith(
      { hostId: HOST, workspaceKey: WS },
      { focus: true, tabId: ROOM_TAB }
    )
    expect(openBot).not.toHaveBeenCalled()
    // This window keeps what it had in front.
    expect(roomTabIds()).toEqual([])
    expect(activeTabId()).toBe('terminal-tab')
    expect(useAppStore.getState().activeWorktreeId).not.toBe(WS)
  })

  it('drops a remembered thread return when another workspace opens during the folder read', async () => {
    openWindow({ snapshot: HOME_HERE, terminals: [], drawsRoom: 'bot-group-thread-1' })
    standOn('before')
    const reading = Promise.withResolvers<void>()
    const folders = Promise.withResolvers<void>()
    useAppStore.setState({
      fetchFolderWorkspaces: () => {
        reading.resolve()
        return folders.promise
      }
    })

    const opening = openBotGroup(group)
    await reading.promise
    activateAndRevealFolderWorkspace('picked')
    folders.resolve()

    const opened = await opening
    expect(useAppStore.getState().activeWorktreeId).toBe('folder:picked')
    expect(opened).toBeNull()
  })

  it('leaves the home down when the person moves on before main answers', async () => {
    openWindow({ snapshot: SPLIT_HOME_HERE })
    const answer = Promise.withResolvers<Awaited<ReturnType<typeof applyLayout>>>()
    applyLayout.mockImplementationOnce(() => answer.promise)

    const opening = openBotGroup(group)
    await vi.waitFor(() => expect(applyLayout).toHaveBeenCalledOnce())
    useAppStore.setState({ activeWorktreeId: 'repo::/moved-on' })
    // Main's frame adds the tab here, then main answers.
    drawRoomTab()
    answer.resolve({ ok: true, result: { tabId: ROOM_TAB } })

    expect(await opening).toBeNull()
    expect(useAppStore.getState().activeWorktreeId).toBe('repo::/moved-on')
  })

  it('keeps another tab the person picks in the home before main answers', async () => {
    openWindow({ snapshot: HOME_HERE, terminals: ['terminal-tab', 'other-tab'] })
    const answer = Promise.withResolvers<Awaited<ReturnType<typeof applyLayout>>>()
    applyLayout.mockImplementationOnce(() => answer.promise)

    const opening = openBotGroup(group)
    await vi.waitFor(() => expect(applyLayout).toHaveBeenCalledOnce())
    useAppStore.getState().activateTab('other-tab', { worktreeId: WS })
    drawRoomTab()
    answer.resolve({ ok: true, result: { tabId: ROOM_TAB } })

    expect(await opening).toBeNull()
    expect(activeTabId()).toBe('other-tab')
  })

  it('keeps the tab the person went back to after picking another before main answers', async () => {
    openWindow({ snapshot: HOME_HERE, terminals: ['terminal-tab', 'other-tab'] })
    const answer = Promise.withResolvers<Awaited<ReturnType<typeof applyLayout>>>()
    applyLayout.mockImplementationOnce(() => answer.promise)

    const opening = openBotGroup(group)
    await vi.waitFor(() => expect(applyLayout).toHaveBeenCalledOnce())
    useAppStore.getState().activateTab('other-tab', { worktreeId: WS })
    useAppStore.getState().activateTab('terminal-tab', { worktreeId: WS })
    drawRoomTab()
    answer.resolve({ ok: true, result: { tabId: ROOM_TAB } })

    expect(await opening).toBeNull()
    expect(activeTabId()).toBe('terminal-tab')
  })

  it.each([
    { frame: 'before', when: 'the host’s frame drew the thread' },
    { frame: 'after', when: 'this window asked main for its tab' }
  ])('keeps a tab picked while the thread is being made, when $when', async ({ frame }) => {
    openWindow({ snapshot: HOME_HERE, terminals: ['terminal-tab', 'other-tab'] })
    useAppStore.setState({ activeWorktreeId: WS, activeView: 'terminal' })
    const made = Promise.withResolvers<void>()
    const { call } = window.api.runtime
    const asked = vi.fn()
    window.api.runtime.call = async (args) => {
      if (args.method !== 'bots.groups.newThread') {
        return call(args)
      }
      asked()
      await made.promise
      return { ...(await call(args)), result: { group, threadId: 'bot-group-thread-1' } }
    }

    const starting = startBotGroupThread(group)
    await vi.waitFor(() => expect(asked).toHaveBeenCalledOnce())
    useAppStore.getState().activateTab('other-tab', { worktreeId: WS })
    if (frame === 'before') {
      drawRoomTab('bot-group-thread-1')
    } else {
      applyLayout.mockImplementationOnce(async () => {
        drawRoomTab('bot-group-thread-1')
        return { ok: true, result: { tabId: ROOM_TAB } }
      })
    }
    made.resolve()
    await starting

    expect(activeTabId()).toBe('other-tab')
  })

  it.each([
    { does: 'keeps the tab picked after', pick: 'third-tab', front: 'third-tab' },
    { does: 'still opens the room after', pick: null, front: ROOM_TAB }
  ])('$does the front tab closed before main answers', async ({ pick, front }) => {
    openWindow({ snapshot: HOME_HERE, terminals: ['terminal-tab', 'other-tab', 'third-tab'] })
    const answer = Promise.withResolvers<Awaited<ReturnType<typeof applyLayout>>>()
    applyLayout.mockImplementationOnce(() => answer.promise)

    const opening = openBotGroup(group)
    await vi.waitFor(() => expect(applyLayout).toHaveBeenCalledOnce())
    useAppStore.getState().closeUnifiedTab('terminal-tab')
    if (pick) {
      useAppStore.getState().activateTab(pick, { worktreeId: WS })
    }
    drawRoomTab()
    answer.resolve({ ok: true, result: { tabId: ROOM_TAB } })
    await opening

    expect(activeTabId()).toBe(front)
  })

  it('M1: seeds no terminal in a home whose only tab another window shows', async () => {
    openWindow({ snapshot: SPLIT_HOME_HERE, terminals: [] })

    await openBotGroup(group)

    await vi.waitFor(() => expect(select).toHaveBeenCalledOnce())
    expect(useAppStore.getState().tabsByWorktree[WS]).toEqual([])
  })

  it('M2: hands the group, or the very room picked, to the window holding its home', async () => {
    openWindow({ snapshot: HOME_ELSEWHERE })

    await openBotGroup(group)
    expect(openBot).toHaveBeenCalledExactlyOnceWith(requestFor())
    await openBotGroup(group, group.id)

    expect(openBot).toHaveBeenLastCalledWith(requestFor(group.id))
    expect(applyLayout).not.toHaveBeenCalled()
    expect(select).not.toHaveBeenCalled()
  })

  it('opens in place in a tab window drawing the room, whoever holds its home', async () => {
    openWindow({
      key: TAB_WINDOW,
      kind: 'tab',
      drawsRoom: group.id,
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

    await openBotGroup(group)

    expect(activeTabId()).toBe(ROOM_TAB)
    expect(openBot).not.toHaveBeenCalled()
    expect(select).not.toHaveBeenCalled()
  })

  it('M2: has an error to show when the window holding the home cannot take the room', async () => {
    openWindow({ snapshot: HOME_ELSEWHERE })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const refuses = async () => ({ ok: false })
    const fails = async () => {
      throw new Error('no window')
    }

    for (const answer of [refuses, fails]) {
      openBot.mockImplementationOnce(answer)
      const failed = await openBotGroupRoom(group, group.id, group.name).catch(
        (error: unknown) => error
      )
      expect(failed).toBeInstanceOf(BotGroupRoomUnavailableError)
      expect(failed).toMatchObject({
        message: 'Something went wrong. Try again.',
        userNotified: false
      })
    }
    expect(select).not.toHaveBeenCalled()
  })

  it('opens the requested chat ahead of an earlier external link', async () => {
    openWindow({ snapshot: HOME_HERE })
    standOn('before')
    const link = Promise.withResolvers<void>()
    const earlier = runBotThreadOpen('earlier-link', async (signal) => {
      await link.promise
      if (!signal.aborted) {
        standOn('picked')
      }
    })
    const request = Promise.withResolvers<string>()
    const opened = openAfterChatRequest(
      () => request.promise,
      async (folderId) => {
        standOn(folderId)
        return true
      }
    )
    link.resolve()
    await earlier
    request.resolve(FOLDER_ID)
    expect(await opened).toBe(true)
    expect(useAppStore.getState().activeWorktreeId).toBe(WS)
  })

  it('keeps later workspace navigation when a chat request finishes late', async () => {
    openWindow({ snapshot: HOME_HERE })
    standOn('before')
    const request = Promise.withResolvers<string>()
    const opened = openAfterChatRequest(
      () => request.promise,
      async () => {
        standOn(FOLDER_ID)
        return true
      }
    )
    const after = standOn('picked')
    request.resolve('new-home')
    expect(await opened).toBe(false)
    expect(useAppStore.getState().activeWorktreeId).toBe(after)
  })

  it('reports a member room main refused after going back from the home it brought up', async () => {
    openWindow({ snapshot: HOME_HERE })
    const before = standOn('before')
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    applyLayout.mockImplementation(async () => ({ ok: false, code: 'invalid_command' }))
    const unavailable = vi.fn()
    const intent = watchChatOpenIntent()

    const outcome = await openBotGroupMemberRoom(
      { structuredSession: { sessionId: 'bot-group-member-1', workspaceId: FOLDER_ID } },
      HOST,
      {
        current: () => !intent.moved(),
        retry: async () => {},
        feedback: { unavailable, gone: vi.fn(), hostCannotOpen: vi.fn() }
      }
    )
    intent.stop()

    expect(useAppStore.getState().activeWorktreeId).toBe(before)
    expect(outcome).toBe('unavailable')
    expect(unavailable).toHaveBeenCalledOnce()
    applyLayout.mockImplementation(async () => ({ ok: true, result: { tabId: ROOM_TAB } }))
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

  it.each([
    { asked: undefined, front: 'thread-tab' },
    { asked: group.id, front: ROOM_TAB }
  ])('keeps the thread it was showing unless a room was picked ($asked)', async (open) => {
    openWindow({
      key: HOME_WINDOW,
      kind: 'workspace',
      snapshot: HOME_ELSEWHERE,
      drawsRoom: group.id
    })
    const { unifiedTabsByWorktree, groupsByWorktree } = useAppStore.getState()
    const thread = { id: 'thread-tab', entityId: 'bot-group-thread-1' }
    useAppStore.setState({
      activeWorktreeId: WS,
      activeView: 'terminal',
      unifiedTabsByWorktree: {
        [WS]: [...unifiedTabsByWorktree[WS]!, { ...unifiedTabsByWorktree[WS]!.at(-1)!, ...thread }]
      },
      groupsByWorktree: { [WS]: [{ ...groupsByWorktree[WS]![0]!, activeTabId: thread.id }] }
    })

    const reported = vi.spyOn(toast, 'error').mockReturnValue('toast')

    await applyBotOpenRequest(requestFor(open.asked))

    expect(reported).not.toHaveBeenCalled()
    expect(activeTabId()).toBe(open.front)
  })

  it('opens it after its own session restore, and reports a room it cannot find', async () => {
    openWindow({
      key: HOME_WINDOW,
      kind: 'workspace',
      snapshot: HOME_ELSEWHERE,
      drawsRoom: group.id
    })
    const reported = vi.spyOn(toast, 'error').mockReturnValue('toast')
    useAppStore.setState({ workspaceSessionReady: false, startupSessionHydrated: false })

    const opening = applyBotOpenRequest(requestFor(group.id))
    // The restore selects a workspace; that is no newer navigation.
    useAppStore.setState({
      activeWorktreeId: 'repo::/restored',
      worktreeNavHistory: ['repo::/restored'],
      worktreeNavHistoryIndex: 0
    })
    useAppStore.setState({ startupSessionHydrated: true })
    useAppStore.setState({ workspaceSessionReady: true })
    await opening
    expect(useAppStore.getState().activeWorktreeId).toBe(WS)
    expect(activeTabId()).toBe(ROOM_TAB)
    expect(reported).not.toHaveBeenCalled()

    await applyBotOpenRequest(requestFor('deleted-thread'))
    expect(reported).toHaveBeenCalledExactlyOnceWith('Something went wrong. Try again.')
  })

  it('says so when it cannot load the bot of a request, and only then', async () => {
    openWindow({ key: HOME_WINDOW, kind: 'workspace', snapshot: HOME_ELSEWHERE })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const reported = vi.spyOn(toast, 'error').mockReturnValue('toast')
    const open = (uid: string) =>
      applyBotOpenRequest({ ...requestFor(), botId: 'bot-gone', target: { kind: 'item', uid } })

    await open('item-1')
    expect(reported).not.toHaveBeenCalled()
    await open('wish:request-1')
    expect(reported).toHaveBeenCalledExactlyOnceWith("Orca couldn't open that. Try again.", {
      id: 'open-request-failed'
    })
  })

  it('stays with a workspace the person picks while it is still restoring', async () => {
    openWindow({ snapshot: HOME_HERE, drawsRoom: group.id })
    standOn('before')
    useAppStore.setState({ workspaceSessionReady: false, startupSessionHydrated: true })

    const opening = applyBotOpenRequest(requestFor(group.id))
    activateAndRevealFolderWorkspace('picked')
    useAppStore.setState({ workspaceSessionReady: true })
    await opening

    expect(useAppStore.getState().activeWorktreeId).toBe(folderWorkspaceKey('picked'))
  })

  it('stays with a teammate’s workspace the person views while it is still restoring', async () => {
    const sharing = await offerTeamSharing()
    onTestFinished(sharing.stop)
    openWindow({ snapshot: HOME_HERE, drawsRoom: group.id })
    Object.assign(window.api.runtime, {
      getStatus: async () => ({ capabilities: [SESSION_TABS_PERSON_LIST_RUNTIME_CAPABILITY] })
    })
    await refreshLocalRuntimeCapabilities()
    standOn('before')
    useAppStore.setState({ workspaceSessionReady: false, startupSessionHydrated: true })

    const opening = applyBotOpenRequest(requestFor(group.id))
    viewTeammateWorkspace(
      { id: 'bot-1', hostId: HOST, folderWorkspaceId: 'picked' },
      'ann',
      'people-row'
    )
    const view = useAppStore.getState().activeWorktreeId
    expect(view).toContain('person:picked')
    useAppStore.setState({ workspaceSessionReady: true })
    await opening

    expect(useAppStore.getState().activeWorktreeId).toBe(view)
  })

  it('stays where the person goes back to from a teammate’s workspace while restoring', async () => {
    const sharing = await offerTeamSharing()
    onTestFinished(sharing.stop)
    openWindow({ snapshot: HOME_HERE, drawsRoom: group.id })
    Object.assign(window.api.runtime, {
      getStatus: async () => ({ capabilities: [SESSION_TABS_PERSON_LIST_RUNTIME_CAPABILITY] })
    })
    await refreshLocalRuntimeCapabilities()
    const before = standOn('before')
    useAppStore.setState({ workspaceSessionReady: false, startupSessionHydrated: true })
    viewTeammateWorkspace(
      { id: 'bot-1', hostId: HOST, folderWorkspaceId: 'picked' },
      'ann',
      'people-row'
    )
    const view = useAppStore.getState().activeWorktreeId!

    const opening = applyBotOpenRequest(requestFor(group.id))
    endTeammateView(view, 'back')
    useAppStore.setState({ workspaceSessionReady: true })
    await opening

    expect(useAppStore.getState().activeWorktreeId).toBe(before)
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
})
