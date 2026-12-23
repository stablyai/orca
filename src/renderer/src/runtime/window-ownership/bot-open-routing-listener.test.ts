// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { toast } from 'sonner'
import { drawTabsFromMain } from '@/store/slices/tabs/tabs-drawn-from-main.test-fixture'
import { fixtureCos } from '@/component-fixtures/fixture-bot-panel'
import { selectFocusedTab } from '@/lib/focused-chat-workers'
import { publishBots, stampBotHost } from '@/lib/bot-catalog-snapshot'
import { readHostBots, refreshBotHost } from '@/lib/bot-catalog'
import { useAppStore } from '@/store'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { createGlobalSettingsFixture } from '../../../../shared/settings/global-settings-test-fixture'
import type {
  BotOpenFileTarget,
  BotOpenRequest
} from '../../../../shared/window-ownership/bot-open-request'
import * as routing from '@/components/terminal-pane/links/files/terminal-file-open-routing'
import { applyBotOpenRequest } from './bot-open-routing-listener'
import { watchChatOpenIntent } from '@/lib/agent-session/open/chat-open-intent'
import * as browser from '@/lib/browser/navigation/http-link-routing'
import {
  setWindowOwnershipSnapshot,
  startWindowOwnershipClientSync
} from '@/lib/workspace/ownership/window-ownership-client'
import {
  workspaceIdentityOf,
  type WindowOwnershipSnapshot
} from '../../../../shared/window-ownership/window-claims'

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (orig) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeRpcClientWithLayoutApply(await orig())
)
vi.mock('@/runtime/workspace-layout/frames/runtime-layout-client', async (orig) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeLayoutClientWithTestFrames(await orig())
)
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))
vi.mock('@/lib/bot-catalog', async (orig) => ({
  ...(await orig<object>()),
  readHostBots: vi.fn(),
  refreshBotHost: vi.fn(async () => {})
}))
vi.mock('@/lib/files/access/user-opened-local-path', () => ({
  statUserOpenedPath: async () => ({ isDirectory: false, escapesWorktree: false })
}))
vi.mock('@/components/terminal-pane/host-files/terminal-host-workspace-file', () => ({
  resolveHostWorkspaceFile: async () => null
}))

const home = 'folder:fw-cos'
it.each(['secondary', 'other'])(
  'checks the initial %s claim before opening a routed URL',
  async (owner) => {
    const initial = Promise.withResolvers<WindowOwnershipSnapshot>()
    const open = vi.spyOn(browser, 'openOwnedHttpLink').mockReturnValue('orca-browser')
    vi.stubGlobal('api', {
      ...window.api,
      ownership: {
        windowKey: 'secondary',
        windowKind: 'workspace',
        get: () => initial.promise,
        onChanged: () => () => {}
      }
    })
    const unsubs: (() => void)[] = []
    onTestFinished(() => {
      unsubs.forEach((unsubscribe) => unsubscribe())
      setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} }, { hydrated: false })
      vi.unstubAllGlobals()
    })
    startWindowOwnershipClientSync(unsubs)
    const opening = applyBotOpenRequest({
      botId: fixtureCos.id,
      hostId: 'local',
      homeWorkspaceKey: home,
      target: { kind: 'web', url: 'https://example.org/', background: false }
    })
    await vi.waitFor(() => expect(readHostBots).toHaveBeenCalled())
    initial.resolve({
      claims: [
        { windowKey: owner, claims: [{ kind: 'workspace', hostId: 'local', workspaceKey: home }] }
      ],
      ownerByWorkspace: { [workspaceIdentityOf('local', home)]: owner }
    })
    await opening
    expect(open).toHaveBeenCalledTimes(owner === 'secondary' ? 1 : 0)
    expect(toast.error).toHaveBeenCalledTimes(owner === 'secondary' ? 0 : 1)
  }
)

it('opens a routed web link once in the current home and rejects a stale home', async () => {
  const open = vi.spyOn(browser, 'openOwnedHttpLink').mockReturnValue('orca-browser')
  const request: BotOpenRequest = {
    botId: fixtureCos.id,
    hostId: 'local',
    homeWorkspaceKey: home,
    target: { kind: 'web', url: 'https://example.org/pull/7', background: false }
  }
  await applyBotOpenRequest(request)
  expect(open).toHaveBeenCalledWith(
    'https://example.org/pull/7',
    expect.objectContaining({
      worktreeId: home,
      forceInApp: true,
      sourceOwner: { kind: 'local' }
    })
  )
  expect(toast.error).not.toHaveBeenCalled()
  await applyBotOpenRequest({ ...request, homeWorkspaceKey: 'folder:stale' })
  expect(open).toHaveBeenCalledTimes(1)
  expect(toast.error).toHaveBeenCalledTimes(1)
})
const folder = makeFolderWorkspace({
  id: fixtureCos.folderWorkspaceId,
  name: 'Home',
  folderPath: '/bot'
})
const ready = { workspaceSessionReady: true, terminalStartupRestorationReady: true }
function receive(
  overrides: Partial<BotOpenFileTarget> = {},
  hostId: BotOpenRequest['hostId'] = 'local'
) {
  return applyBotOpenRequest({
    botId: fixtureCos.id,
    hostId,
    homeWorkspaceKey: 'folder:wrong',
    target: { kind: 'file', path: '/bot/notes.md', confined: true, ...overrides }
  })
}
beforeEach(() => {
  vi.mocked(readHostBots).mockReturnValue([fixtureCos])
  useAppStore.setState({
    ...ready,
    folderWorkspaces: [folder],
    settings: createGlobalSettingsFixture({ openLinksInApp: false })
  })
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.clearAllMocks()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it('blocks a local Item URL before it reaches a selected paired twin of the bot folder', async () => {
  const call = vi.fn().mockRejectedValue(new Error('Unexpected paired request'))
  vi.stubGlobal('api', {
    ...window.api,
    runtimeEnvironments: {
      call,
      prepareBrowserClientHostPlacement: async () => ({ kind: 'server' })
    }
  })
  onTestFinished(() => {
    vi.unstubAllGlobals()
  })
  const status = createCompatibleRuntimeStatusResponse('paired').result
  useAppStore.setState({
    activeWorktreeId: home,
    activeWorkspaceExecutionHostId: 'runtime:paired',
    folderWorkspaces: [
      folder,
      { ...folder, executionHostId: 'runtime:paired', folderPath: '/srv/bot' }
    ],
    runtimeStatusByEnvironmentId: new Map([['paired', { status, checkedAt: 1 }]])
  })
  await applyBotOpenRequest({
    botId: fixtureCos.id,
    hostId: 'local',
    homeWorkspaceKey: home,
    target: { kind: 'web', url: 'https://example.org/private', background: false }
  })
  await vi.waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith(expect.any(String), {
      description: 'Link open was blocked.'
    })
  )
  expect(call).not.toHaveBeenCalled()
})

async function expectFocusedFile(name: string, contentType: 'editor' | 'browser') {
  await vi.waitFor(() => {
    const state = useAppStore.getState()
    expect(state.activeWorktreeId).toBe(home)
    expect(state.activeView).toBe('terminal')
    expect(selectFocusedTab(state, home)).toMatchObject({ contentType, label: name })
  })
}

it.each([
  ['activity', 'notes.md', 'editor'],
  ['settings', 'notes.md', 'editor'],
  ['activity', 'report.html', 'orca-browser'],
  ['settings', 'report.html', 'orca-browser'],
  ['activity', 'source.html', 'editor']
] as const)('switches from %s to %s in the requested %s', async (activeView, name, destination) => {
  const frames = await drawTabsFromMain(useAppStore)
  onTestFinished(frames.close)
  useAppStore.setState({
    activeView,
    activeWorktreeId: null,
    settings: createGlobalSettingsFixture({ openLinksInApp: destination === 'editor' })
  })
  await receive({ path: `/bot/${name}`, destination })
  await expectFocusedFile(name, destination === 'editor' ? 'editor' : 'browser')
})

it.each([true, false])(
  'defers a pending file until startup settles (hydration succeeded: %s)',
  async (hydrationSucceeded) => {
    useAppStore.setState({
      folderWorkspaces: [],
      workspaceSessionReady: false,
      terminalStartupRestorationReady: false
    })
    const pending = receive()
    await Promise.resolve()
    expect(readHostBots).not.toHaveBeenCalled()
    expect(toast.error).not.toHaveBeenCalled()
    useAppStore.setState({ folderWorkspaces: [folder], workspaceSessionReady: true })
    const frames = await drawTabsFromMain(useAppStore)
    onTestFinished(frames.close)
    expect(readHostBots).not.toHaveBeenCalled()
    useAppStore.setState({ hydrationSucceeded, terminalStartupRestorationReady: true })
    await pending
    await expectFocusedFile('notes.md', 'editor')
    expect(toast.error).not.toHaveBeenCalled()
  }
)

it.each([true, false])(
  'rebuilds file scope and preserves the position (confined %s)',
  async (confined) => {
    const open = vi.spyOn(routing, 'openDetectedFilePath').mockImplementation(() => {})
    await receive({ confined, line: 8, column: 3 })
    expect(open).toHaveBeenCalledWith(
      '/bot/notes.md',
      8,
      3,
      expect.objectContaining({ worktreeId: home, worktreePath: '/bot', hostFileOnly: true })
    )
    const deps = open.mock.calls[0][3]
    expect(Boolean(deps.confineTo)).toBe(confined)
    expect(deps.openInOwnerWindow).toBeUndefined()
  }
)
it.each(['bot', 'folder'])('reports a missing %s in the receiving window', async (missing) => {
  if (missing === 'bot') {
    vi.mocked(readHostBots).mockReturnValue([])
  } else {
    useAppStore.setState({ folderWorkspaces: [] })
  }
  await receive()
  if (missing === 'bot') {
    expect(refreshBotHost).toHaveBeenCalledWith('local')
  }
  expect(toast.error).toHaveBeenCalledWith("Couldn't open notes.md")
})
it('refuses a confined file outside the resolved home', async () => {
  const open = vi.spyOn(routing, 'openDetectedFilePath')
  await receive({ path: '/elsewhere/notes.md' })
  expect(open).not.toHaveBeenCalled()
  expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("isn't in this bot's folder"))
})

it.each([true, false])('loads a missing paired home once (found: %s)', async (found) => {
  const hostId = 'runtime:paired'
  vi.mocked(readHostBots).mockReturnValue([stampBotHost(hostId, fixtureCos)])
  const open = vi.spyOn(routing, 'openDetectedFilePath').mockImplementation(() => {})
  const fetchFolderWorkspaces = vi.fn(async () => {
    if (found) {
      useAppStore.setState({
        folderWorkspaces: [folder, { ...folder, executionHostId: hostId, folderPath: '/srv/bot' }]
      })
    }
  })
  useAppStore.setState({ fetchFolderWorkspaces })
  await receive({ path: '/srv/bot/notes.md' }, hostId)
  expect(fetchFolderWorkspaces).toHaveBeenCalledExactlyOnceWith({ runtimeEnvironmentId: 'paired' })
  if (found) {
    expect(open).toHaveBeenCalledWith(
      '/srv/bot/notes.md',
      null,
      null,
      expect.objectContaining({ worktreePath: '/srv/bot', runtimeEnvironmentId: 'paired' })
    )
    expect(toast.error).not.toHaveBeenCalled()
  } else {
    expect(open).not.toHaveBeenCalled()
    expect(toast.error).toHaveBeenCalledWith("Couldn't open notes.md")
  }
})

it('discards a delayed bot refresh when a newer file opens', async () => {
  const refresh = Promise.withResolvers<void>()
  vi.mocked(readHostBots).mockReturnValueOnce([])
  vi.mocked(refreshBotHost).mockReturnValueOnce(refresh.promise)
  const open = vi.spyOn(routing, 'openDetectedFilePath').mockImplementation(() => {})
  const older = receive()
  await vi.waitFor(() => expect(refreshBotHost).toHaveBeenCalled())
  await receive({ path: '/bot/new.md' })
  refresh.resolve()
  await older
  expect(open).toHaveBeenCalledExactlyOnceWith('/bot/new.md', null, null, expect.anything())
  expect(toast.error).not.toHaveBeenCalled()
})

it.each(['home', 'item'] as const)(
  'opens the bot home for a %s open taken before its workspaces load',
  async (kind) => {
    useAppStore.setState({
      workspaceSessionReady: false,
      folderWorkspaces: [],
      activeWorktreeId: null
    })
    const opening = applyBotOpenRequest({
      botId: fixtureCos.id,
      hostId: 'local',
      homeWorkspaceKey: home,
      target: kind === 'home' ? { kind } : { kind, uid: 'item-1' }
    })
    expect(readHostBots).not.toHaveBeenCalled()
    useAppStore.setState({ ...ready, folderWorkspaces: [folder] })
    await opening
    expect(useAppStore.getState().activeWorktreeId).toBe(home)
  }
)

it('opens the bot workspace and reveals the Chats panel for a routed chats target from non-terminal views', async () => {
  useAppStore.setState({
    ...ready,
    folderWorkspaces: [folder],
    activeView: 'activity',
    activeWorktreeId: null,
    rightSidebarOpen: false,
    rightSidebarTab: 'explorer'
  })
  useAppStore.getState().createUnifiedTab(home, 'agent-session', {
    entityId: 'home-chat',
    label: 'Home',
    activate: true
  })
  await applyBotOpenRequest({
    botId: fixtureCos.id,
    hostId: 'local',
    homeWorkspaceKey: home,
    target: { kind: 'chats' }
  })
  await vi.waitFor(() => {
    const state = useAppStore.getState()
    expect(state.activeView).toBe('terminal')
    expect(state.activeWorktreeId).toBe(home)
    expect(state.rightSidebarOpen).toBe(true)
    expect(state.rightSidebarTab).toBe('bot-chats')
  })
})

it('discards a delayed routed chats request when a same-workspace chat open starts during bot refresh', async () => {
  const refresh = Promise.withResolvers<void>()
  vi.mocked(readHostBots).mockReturnValueOnce([]).mockReturnValue([fixtureCos])
  vi.mocked(refreshBotHost).mockReturnValueOnce(refresh.promise)
  useAppStore.setState({
    ...ready,
    folderWorkspaces: [folder],
    activeWorktreeId: home,
    rightSidebarOpen: false,
    rightSidebarTab: 'explorer'
  })

  const opening = applyBotOpenRequest({
    botId: fixtureCos.id,
    hostId: 'local',
    homeWorkspaceKey: home,
    target: { kind: 'chats' }
  })
  await vi.waitFor(() => expect(refreshBotHost).toHaveBeenCalledWith('local'))

  const userChatIntent = watchChatOpenIntent('local\0folder:fw-cos\0chat-a')
  refresh.resolve()
  await opening

  expect(userChatIntent.moved()).toBe(false)
  expect(useAppStore.getState().rightSidebarOpen).toBe(false)
  expect(toast.error).not.toHaveBeenCalled()
  userChatIntent.stop()
})

it('discards a delayed routed chats request when the user navigates elsewhere during bot refresh', async () => {
  const refresh = Promise.withResolvers<void>()
  vi.mocked(readHostBots).mockReturnValueOnce([]).mockReturnValue([fixtureCos])
  vi.mocked(refreshBotHost).mockReturnValueOnce(refresh.promise)
  useAppStore.setState({
    ...ready,
    folderWorkspaces: [folder],
    activeWorktreeId: null,
    rightSidebarOpen: false,
    rightSidebarTab: 'explorer'
  })

  const opening = applyBotOpenRequest({
    botId: fixtureCos.id,
    hostId: 'local',
    homeWorkspaceKey: home,
    target: { kind: 'chats' }
  })
  await vi.waitFor(() => expect(refreshBotHost).toHaveBeenCalledWith('local'))

  // User selects another workspace and begins opening a chat while the catalog refresh is still pending.
  useAppStore.setState({
    activeWorktreeId: 'folder:other-bot',
    activeWorkspaceKey: 'folder:other-bot'
  })
  const userChatIntent = watchChatOpenIntent('local\0folder:other-bot\0chat-b')

  refresh.resolve()
  await opening

  const state = useAppStore.getState()
  expect(state.activeWorktreeId).toBe('folder:other-bot')
  expect(state.rightSidebarOpen).toBe(false)
  expect(state.rightSidebarTab).toBe('explorer')
  expect(userChatIntent.moved()).toBe(false)
  expect(toast.error).not.toHaveBeenCalled()
  userChatIntent.stop()
})

it('discards a delayed routed chats request when the user navigates elsewhere while waiting for readiness', async () => {
  useAppStore.setState({
    workspaceSessionReady: false,
    terminalStartupRestorationReady: false,
    folderWorkspaces: [folder],
    activeWorktreeId: null,
    rightSidebarOpen: false,
    rightSidebarTab: 'explorer'
  })

  const opening = applyBotOpenRequest({
    botId: fixtureCos.id,
    hostId: 'local',
    homeWorkspaceKey: home,
    target: { kind: 'chats' }
  })
  useAppStore.setState({
    activeWorktreeId: 'folder:other-bot',
    activeWorkspaceKey: 'folder:other-bot'
  })
  useAppStore.setState({ ...ready })
  await opening

  const state = useAppStore.getState()
  expect(state.activeWorktreeId).toBe('folder:other-bot')
  expect(state.rightSidebarOpen).toBe(false)
  expect(state.rightSidebarTab).toBe('explorer')
  expect(toast.error).not.toHaveBeenCalled()
})

it('preserves a same-workspace chat intent started during readiness wait and discards the routed chats request', async () => {
  useAppStore.setState({
    workspaceSessionReady: false,
    terminalStartupRestorationReady: false,
    folderWorkspaces: [folder],
    activeWorktreeId: home,
    rightSidebarOpen: false,
    rightSidebarTab: 'explorer'
  })

  const opening = applyBotOpenRequest({
    botId: fixtureCos.id,
    hostId: 'local',
    homeWorkspaceKey: home,
    target: { kind: 'chats' }
  })
  const userChatIntent = watchChatOpenIntent(`local\0${home}\0chat-a`)
  useAppStore.setState({ ...ready })
  await opening

  expect(userChatIntent.moved()).toBe(false)
  expect(useAppStore.getState().rightSidebarOpen).toBe(false)
  expect(toast.error).not.toHaveBeenCalled()
  userChatIntent.stop()
})

it('aborts an in-flight routed itemNumber lookup when a newer routed chats open commits', async () => {
  const itemLookup = Promise.withResolvers<unknown>()
  const rpc = await import('@/runtime/rpc/calls/runtime-rpc-call')
  const callSpy = vi.spyOn(rpc, 'callRuntimeRpc').mockImplementation((_target, method) => {
    if (method === 'bots.items.owner.show') {
      return itemLookup.promise
    }
    return Promise.resolve({})
  })
  useAppStore.setState({
    ...ready,
    folderWorkspaces: [folder],
    activeWorktreeId: home,
    activeView: 'terminal',
    rightSidebarOpen: false,
    rightSidebarTab: 'explorer'
  })
  useAppStore.getState().createUnifiedTab(home, 'agent-session', {
    entityId: 'home-chat',
    label: 'Home',
    activate: true
  })

  const olderItem = applyBotOpenRequest({
    botId: fixtureCos.id,
    hostId: 'local',
    homeWorkspaceKey: home,
    target: { kind: 'itemNumber', number: 7 }
  })
  await vi.waitFor(() =>
    expect(callSpy).toHaveBeenCalledWith(expect.anything(), 'bots.items.owner.show', {
      item: '7',
      newest: true
    })
  )

  await applyBotOpenRequest({
    botId: fixtureCos.id,
    hostId: 'local',
    homeWorkspaceKey: home,
    target: { kind: 'chats' }
  })
  expect(useAppStore.getState().rightSidebarTab).toBe('bot-chats')

  itemLookup.resolve({ item: { uid: 'item-7', owner: { botId: fixtureCos.id } } })
  await olderItem

  expect(useAppStore.getState().rightSidebarTab).toBe('bot-chats')
  expect(toast.error).not.toHaveBeenCalled()
})

it('does not cancel an overlapping settings request when a routed chats request fails to resolve its bot', async () => {
  const settingsRefresh = Promise.withResolvers<void>()
  const otherBot = { ...fixtureCos, id: 'bot-settings-target' }
  vi.mocked(readHostBots)
    .mockReturnValueOnce([]) // settings initial miss
    .mockReturnValueOnce([]) // chats initial miss
    .mockReturnValueOnce([]) // chats after refresh -> missing
    .mockReturnValue([otherBot]) // settings after refresh -> found
  vi.mocked(refreshBotHost)
    .mockReturnValueOnce(settingsRefresh.promise)
    .mockResolvedValueOnce(undefined)

  useAppStore.setState({
    ...ready,
    folderWorkspaces: [folder],
    activeView: 'terminal',
    rightSidebarOpen: false,
    rightSidebarTab: 'explorer'
  })

  publishBots([otherBot], undefined, 'local')
  try {
    const settingsOpen = applyBotOpenRequest({
      botId: otherBot.id,
      hostId: 'local',
      homeWorkspaceKey: home,
      target: { kind: 'settings' }
    })
    await applyBotOpenRequest({
      botId: 'bot-missing',
      hostId: 'local',
      homeWorkspaceKey: 'folder:missing',
      target: { kind: 'chats' }
    })
    expect(toast.error).toHaveBeenCalledWith("Couldn't open this bot's chats.")

    settingsRefresh.resolve()
    await settingsOpen

    expect(useAppStore.getState().rightSidebarOpen).toBe(true)
    expect(useAppStore.getState().rightSidebarTab).toBe('bot-activity')
  } finally {
    publishBots([], undefined, 'local')
  }
})

it.each(['bot', 'folder'] as const)(
  'reports a missing %s when applying a routed chats request',
  async (missing) => {
    if (missing === 'bot') {
      vi.mocked(readHostBots).mockReturnValue([])
    } else {
      useAppStore.setState({ folderWorkspaces: [] })
    }
    await applyBotOpenRequest({
      botId: fixtureCos.id,
      hostId: 'local',
      homeWorkspaceKey: home,
      target: { kind: 'chats' }
    })
    expect(toast.error).toHaveBeenCalledWith("Couldn't open this bot's chats.")
  }
)

it('does not cancel a pending local home open when an itemNumber lookup forwards to another window', async () => {
  const otherBot = { ...fixtureCos, id: 'bot-other', folderWorkspaceId: 'fw-other' }
  const openBot = vi.fn(async () => ({ ok: true }))
  const homeRefresh = Promise.withResolvers<void>()
  const rpc = await import('@/runtime/rpc/calls/runtime-rpc-call')
  vi.spyOn(rpc, 'callRuntimeRpc').mockImplementation((_target, method) => {
    if (method === 'bots.items.owner.show') {
      return Promise.resolve({ item: { uid: 'item-9', owner: { botId: otherBot.id } } })
    }
    return Promise.resolve({})
  })
  vi.stubGlobal('api', {
    ...window.api,
    ownership: {
      windowKey: 'secondary',
      windowKind: 'workspace',
      get: async () => ({ claims: [], ownerByWorkspace: {} }),
      onChanged: () => () => {},
      openBot
    }
  })
  const unsubs: (() => void)[] = []
  onTestFinished(() => {
    unsubs.forEach((unsubscribe) => unsubscribe())
    setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} }, { hydrated: false })
    publishBots([], undefined, 'local')
    vi.unstubAllGlobals()
  })
  startWindowOwnershipClientSync(unsubs)
  setWindowOwnershipSnapshot(
    {
      claims: [],
      ownerByWorkspace: {
        [workspaceIdentityOf('local', home)]: 'secondary',
        [workspaceIdentityOf('local', 'folder:fw-other')]: 'other'
      }
    },
    { hydrated: true }
  )
  publishBots([fixtureCos, otherBot], undefined, 'local')
  vi.mocked(readHostBots).mockReturnValueOnce([]).mockReturnValue([fixtureCos, otherBot])
  vi.mocked(refreshBotHost).mockReturnValueOnce(homeRefresh.promise)
  useAppStore.setState({ ...ready, folderWorkspaces: [folder], activeWorktreeId: null })

  const pendingHome = applyBotOpenRequest({
    botId: fixtureCos.id,
    hostId: 'local',
    homeWorkspaceKey: home,
    target: { kind: 'home' }
  })
  await vi.waitFor(() => expect(refreshBotHost).toHaveBeenCalledWith('local'))

  await applyBotOpenRequest({
    botId: fixtureCos.id,
    hostId: 'local',
    homeWorkspaceKey: home,
    target: { kind: 'itemNumber', number: 9 }
  })
  expect(openBot).toHaveBeenCalledWith(
    expect.objectContaining({
      botId: otherBot.id,
      homeWorkspaceKey: 'folder:fw-other',
      target: { kind: 'item', uid: 'item-9' }
    })
  )

  homeRefresh.resolve()
  await pendingHome
  expect(useAppStore.getState().activeWorktreeId).toBe(home)
})

it('aborts all overlapping itemNumber lookups when a newer routed chats open commits', async () => {
  const firstLookup = Promise.withResolvers<unknown>()
  const secondLookup = Promise.withResolvers<unknown>()
  const rpc = await import('@/runtime/rpc/calls/runtime-rpc-call')
  vi.spyOn(rpc, 'callRuntimeRpc').mockImplementation((_target, method, params) => {
    if (method === 'bots.items.owner.show') {
      const item =
        typeof params === 'object' && params !== null && 'item' in params ? params.item : undefined
      return item === '1' ? firstLookup.promise : secondLookup.promise
    }
    return Promise.resolve({})
  })
  useAppStore.setState({
    ...ready,
    folderWorkspaces: [folder],
    activeWorktreeId: home,
    activeView: 'terminal',
    rightSidebarOpen: false,
    rightSidebarTab: 'explorer'
  })
  useAppStore.getState().createUnifiedTab(home, 'agent-session', {
    entityId: 'home-chat',
    label: 'Home',
    activate: true
  })

  const olderFirst = applyBotOpenRequest({
    botId: fixtureCos.id,
    hostId: 'local',
    homeWorkspaceKey: home,
    target: { kind: 'itemNumber', number: 1 }
  })
  const olderSecond = applyBotOpenRequest({
    botId: fixtureCos.id,
    hostId: 'local',
    homeWorkspaceKey: home,
    target: { kind: 'itemNumber', number: 2 }
  })
  await Promise.resolve()

  await applyBotOpenRequest({
    botId: fixtureCos.id,
    hostId: 'local',
    homeWorkspaceKey: home,
    target: { kind: 'chats' }
  })
  expect(useAppStore.getState().rightSidebarTab).toBe('bot-chats')

  firstLookup.resolve({ item: { uid: 'item-1', owner: { botId: fixtureCos.id } } })
  secondLookup.resolve({ item: { uid: 'item-2', owner: { botId: fixtureCos.id } } })
  await Promise.all([olderFirst, olderSecond])

  expect(useAppStore.getState().rightSidebarTab).toBe('bot-chats')
  expect(toast.error).not.toHaveBeenCalled()
})

it('suppresses the chats failure toast when a newer same-workspace chat supersedes the Home open RPC', async () => {
  const homeChatRpc = Promise.withResolvers<unknown>()
  const rpc = await import('@/runtime/rpc/calls/runtime-rpc-call')
  const callSpy = vi.spyOn(rpc, 'callRuntimeRpc').mockImplementation((_target, method) => {
    if (method === 'bots.chat.open') {
      return homeChatRpc.promise
    }
    return Promise.resolve({})
  })
  useAppStore.setState({
    ...ready,
    folderWorkspaces: [folder],
    activeWorktreeId: home,
    activeView: 'terminal',
    rightSidebarOpen: false,
    rightSidebarTab: 'explorer'
  })

  const opening = applyBotOpenRequest({
    botId: fixtureCos.id,
    hostId: 'local',
    homeWorkspaceKey: home,
    target: { kind: 'chats' }
  })
  await vi.waitFor(() =>
    expect(callSpy).toHaveBeenCalledWith(
      expect.anything(),
      'bots.chat.open',
      {
        botId: fixtureCos.id
      },
      undefined
    )
  )

  const newerChat = watchChatOpenIntent(`local\0${home}\0chat-newer`)
  homeChatRpc.resolve({ sessionId: 'home-session' })
  await opening

  expect(newerChat.moved()).toBe(false)
  expect(useAppStore.getState().rightSidebarOpen).toBe(false)
  expect(toast.error).not.toHaveBeenCalled()
  newerChat.stop()
})

it('keeps a newer routed chats request when an older routed home commits first after readiness', async () => {
  useAppStore.setState({
    workspaceSessionReady: false,
    terminalStartupRestorationReady: false,
    folderWorkspaces: [folder],
    activeWorktreeId: null,
    activeView: 'activity',
    rightSidebarOpen: false,
    rightSidebarTab: 'explorer'
  })
  useAppStore.getState().createUnifiedTab(home, 'agent-session', {
    entityId: 'home-chat',
    label: 'Home',
    activate: true
  })

  const olderHome = applyBotOpenRequest({
    botId: fixtureCos.id,
    hostId: 'local',
    homeWorkspaceKey: home,
    target: { kind: 'home' }
  })
  const newerChats = applyBotOpenRequest({
    botId: fixtureCos.id,
    hostId: 'local',
    homeWorkspaceKey: home,
    target: { kind: 'chats' }
  })

  useAppStore.setState({ ...ready })
  await Promise.all([olderHome, newerChats])

  const state = useAppStore.getState()
  expect(state.activeWorktreeId).toBe(home)
  expect(state.rightSidebarOpen).toBe(true)
  expect(state.rightSidebarTab).toBe('bot-chats')
  expect(toast.error).not.toHaveBeenCalled()
})

it('discards an older waiting chats request when a newer routed settings open succeeds on the active home', async () => {
  publishBots([fixtureCos], undefined, 'local')
  onTestFinished(() => publishBots([], undefined, 'local'))
  useAppStore.setState({
    workspaceSessionReady: false,
    terminalStartupRestorationReady: false,
    folderWorkspaces: [folder],
    activeWorktreeId: home,
    activeView: 'terminal',
    rightSidebarOpen: false,
    rightSidebarTab: 'explorer'
  })
  useAppStore.getState().createUnifiedTab(home, 'agent-session', {
    entityId: 'home-chat',
    label: 'Home',
    activate: true
  })

  const olderChats = applyBotOpenRequest({
    botId: fixtureCos.id,
    hostId: 'local',
    homeWorkspaceKey: home,
    target: { kind: 'chats' }
  })
  await applyBotOpenRequest({
    botId: fixtureCos.id,
    hostId: 'local',
    homeWorkspaceKey: home,
    target: { kind: 'settings' }
  })
  expect(useAppStore.getState().rightSidebarOpen).toBe(true)
  expect(useAppStore.getState().rightSidebarTab).toBe('bot-activity')

  useAppStore.setState({ ...ready })
  await olderChats

  expect(useAppStore.getState().rightSidebarOpen).toBe(true)
  expect(useAppStore.getState().rightSidebarTab).toBe('bot-activity')
  expect(toast.error).not.toHaveBeenCalled()
})
