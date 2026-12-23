// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { toast } from 'sonner'
import { fixtureCos } from '@/component-fixtures/fixture-bot-panel'
import { publishBots, stampBotHost } from '@/lib/bot-catalog-snapshot'
import { readHostBots, refreshBotHost } from '@/lib/bot-catalog'
import * as sharedHosts from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import * as existingSession from '@/lib/agent-session/open/open-existing-structured-session'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import {
  setWindowOwnershipSnapshot,
  startWindowOwnershipClientSync
} from '@/lib/workspace/ownership/window-ownership-client'
import { workspaceIdentityOf } from '../../../../shared/window-ownership/window-claims'
import { applyBotOpenRequest } from './bot-open-routing-listener'

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))
vi.mock('@/lib/bot-catalog', async (orig) => ({
  ...(await orig<object>()),
  readHostBots: vi.fn(),
  refreshBotHost: vi.fn(async () => {})
}))

const botA = { ...fixtureCos, id: 'bot-a', folderWorkspaceId: 'fw-a' }
const botB = { ...fixtureCos, id: 'bot-b', folderWorkspaceId: 'fw-b' }
const homeA = 'folder:fw-a'
const homeB = 'folder:fw-b'
const folderA = makeFolderWorkspace({ id: botA.folderWorkspaceId, name: 'Bot A', folderPath: '/a' })
const folderB = makeFolderWorkspace({ id: botB.folderWorkspaceId, name: 'Bot B', folderPath: '/b' })
const ready = { workspaceSessionReady: true, terminalStartupRestorationReady: true }

beforeEach(() => {
  vi.mocked(readHostBots).mockReturnValue([botA, botB])
  useAppStore.setState({
    ...ready,
    folderWorkspaces: [folderA, folderB],
    activeView: 'terminal',
    activeWorktreeId: null,
    rightSidebarOpen: false,
    rightSidebarTab: 'explorer'
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.clearAllMocks()
  publishBots([], undefined, 'local')
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it('still forwards an unresolved cross-window itemNumber after a newer local settings commit without disturbing local settings', async () => {
  const itemLookup = Promise.withResolvers<unknown>()
  const openBot = vi.fn(async () => ({ ok: true }))
  const rpc = await import('@/runtime/rpc/calls/runtime-rpc-call')
  vi.spyOn(rpc, 'callRuntimeRpc').mockImplementation((_target, method) => {
    if (method === 'bots.items.owner.show') {
      return itemLookup.promise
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
    vi.unstubAllGlobals()
  })
  startWindowOwnershipClientSync(unsubs)
  setWindowOwnershipSnapshot(
    {
      claims: [],
      ownerByWorkspace: {
        [workspaceIdentityOf('local', homeA)]: 'secondary',
        [workspaceIdentityOf('local', homeB)]: 'other'
      }
    },
    { hydrated: true }
  )
  publishBots([botA, botB], undefined, 'local')

  const pendingItem = applyBotOpenRequest({
    botId: botA.id,
    hostId: 'local',
    homeWorkspaceKey: homeA,
    target: { kind: 'itemNumber', number: 42 }
  })
  await Promise.resolve()

  await applyBotOpenRequest({
    botId: botA.id,
    hostId: 'local',
    homeWorkspaceKey: homeA,
    target: { kind: 'settings' }
  })
  expect(useAppStore.getState().activeWorktreeId).toBe(homeA)
  expect(useAppStore.getState().rightSidebarTab).toBe('bot-activity')

  itemLookup.resolve({ item: { uid: 'item-42', owner: { botId: botB.id } } })
  await pendingItem

  expect(openBot).toHaveBeenCalledWith(
    expect.objectContaining({
      botId: botB.id,
      homeWorkspaceKey: homeB,
      target: { kind: 'item', uid: 'item-42' }
    })
  )
  expect(useAppStore.getState().activeWorktreeId).toBe(homeA)
  expect(useAppStore.getState().rightSidebarTab).toBe('bot-activity')
  expect(toast.error).not.toHaveBeenCalled()
})

it('does not let an older routed chats Home fallback discard a newer routed chats request', async () => {
  const homeRpcA = Promise.withResolvers<unknown>()
  const rpc = await import('@/runtime/rpc/calls/runtime-rpc-call')
  vi.spyOn(rpc, 'callRuntimeRpc').mockImplementation((_target, method, params) => {
    if (method === 'bots.chat.open') {
      const botId =
        typeof params === 'object' && params !== null && 'botId' in params
          ? params.botId
          : undefined
      if (botId === botA.id) {
        return homeRpcA.promise
      }
      return Promise.resolve({ sessionId: 'home-b' })
    }
    return Promise.resolve({})
  })
  useAppStore.setState({
    workspaceSessionReady: false,
    terminalStartupRestorationReady: false,
    folderWorkspaces: [folderA, folderB],
    activeWorktreeId: null
  })
  useAppStore.getState().createUnifiedTab(homeB, 'agent-session', {
    entityId: 'home-b-tab',
    label: 'Home B',
    activate: true
  })

  const olderChatsA = applyBotOpenRequest({
    botId: botA.id,
    hostId: 'local',
    homeWorkspaceKey: homeA,
    target: { kind: 'chats' }
  })
  const newerChatsB = applyBotOpenRequest({
    botId: botB.id,
    hostId: 'local',
    homeWorkspaceKey: homeB,
    target: { kind: 'chats' }
  })

  useAppStore.setState({ ...ready })
  await newerChatsB

  expect(useAppStore.getState().activeWorktreeId).toBe(homeB)
  expect(useAppStore.getState().rightSidebarOpen).toBe(true)
  expect(useAppStore.getState().rightSidebarTab).toBe('bot-chats')

  homeRpcA.resolve({ sessionId: 'home-a' })
  await olderChatsA

  expect(useAppStore.getState().activeWorktreeId).toBe(homeB)
  expect(useAppStore.getState().rightSidebarTab).toBe('bot-chats')
  expect(toast.error).not.toHaveBeenCalled()
})

it('tags delayed Home activation after catalog fetch so an older chats fallback does not cancel a newer chats request', async () => {
  const refreshB = Promise.withResolvers<void>()
  const fetchFoldersA = Promise.withResolvers<void>()
  const rpc = await import('@/runtime/rpc/calls/runtime-rpc-call')
  vi.spyOn(rpc, 'callRuntimeRpc').mockImplementation((_target, method) => {
    if (method === 'bots.chat.open') {
      return Promise.resolve({ sessionId: 'home-a' })
    }
    return Promise.resolve({})
  })
  vi.mocked(readHostBots)
    .mockReturnValueOnce([botA]) // chats A initial hit
    .mockReturnValueOnce([]) // chats B initial miss
    .mockReturnValue([botA, botB]) // chats B after refresh
  vi.mocked(refreshBotHost).mockReturnValueOnce(refreshB.promise)

  useAppStore.setState({
    ...ready,
    folderWorkspaces: [folderB],
    activeWorktreeId: null,
    fetchFolderWorkspaces: vi.fn(async () => {
      await fetchFoldersA.promise
      useAppStore.setState({ folderWorkspaces: [folderA, folderB] })
    })
  })
  useAppStore.getState().createUnifiedTab(homeB, 'agent-session', {
    entityId: 'home-b-tab',
    label: 'Home B',
    activate: true
  })

  const olderChatsA = applyBotOpenRequest({
    botId: botA.id,
    hostId: 'local',
    homeWorkspaceKey: homeA,
    target: { kind: 'chats' }
  })
  const newerChatsB = applyBotOpenRequest({
    botId: botB.id,
    hostId: 'local',
    homeWorkspaceKey: homeB,
    target: { kind: 'chats' }
  })
  await vi.waitFor(() => expect(refreshBotHost).toHaveBeenCalledWith('local'))

  fetchFoldersA.resolve()
  await olderChatsA
  expect(useAppStore.getState().activeWorktreeId).toBe(homeA)

  refreshB.resolve()
  await newerChatsB

  expect(useAppStore.getState().activeWorktreeId).toBe(homeB)
  expect(useAppStore.getState().rightSidebarOpen).toBe(true)
  expect(useAppStore.getState().rightSidebarTab).toBe('bot-chats')
  expect(toast.error).not.toHaveBeenCalled()
})

it.each(['failed', 'superseded'] as const)(
  'handles shared-bot Home restore %s accurately for failure toast reporting',
  async (resultKind) => {
    const sharedHostId = 'runtime:shared-1' as const
    const sharedBot = stampBotHost(sharedHostId, {
      ...fixtureCos,
      id: 'bot-shared',
      folderWorkspaceId: 'fw-shared'
    })
    const sharedHome = 'folder:fw-shared'
    const sharedFolder = makeFolderWorkspace({
      id: sharedBot.folderWorkspaceId,
      name: 'Shared Bot',
      folderPath: '/shared',
      executionHostId: sharedHostId
    })
    vi.mocked(readHostBots).mockReturnValue([sharedBot])
    vi.spyOn(sharedHosts, 'sharedBotHostOf').mockImplementation((hostId) =>
      hostId === sharedHostId
        ? {
            environmentId: 'shared-1',
            shareId: 'share-1',
            botId: sharedBot.id,
            botName: 'Shared Bot',
            ownerName: 'Teammate',
            link: 'live',
            holds: false,
            held: []
          }
        : null
    )
    vi.spyOn(sharedHosts, 'dialSharedBotHostNow').mockImplementation(() => {})
    const rpc = await import('@/runtime/rpc/calls/runtime-rpc-call')
    vi.spyOn(rpc, 'callRuntimeRpc').mockImplementation((_target, method) => {
      if (method === 'bots.chat.open') {
        return Promise.resolve({ sessionId: 'shared-home-session' })
      }
      return Promise.resolve({})
    })
    vi.spyOn(existingSession, 'openDesktopStructuredSessionInteraction').mockResolvedValue(
      resultKind === 'failed'
        ? { kind: 'failed', failure: { reason: 'unreachable', beforeEffects: true } }
        : { kind: 'superseded' }
    )

    useAppStore.setState({
      ...ready,
      folderWorkspaces: [sharedFolder],
      activeWorktreeId: null,
      rightSidebarOpen: false,
      rightSidebarTab: 'explorer'
    })

    await applyBotOpenRequest({
      botId: sharedBot.id,
      hostId: sharedHostId,
      homeWorkspaceKey: sharedHome,
      target: { kind: 'chats' }
    })

    expect(useAppStore.getState().rightSidebarOpen).toBe(false)
    if (resultKind === 'failed') {
      expect(toast.error).toHaveBeenCalledWith("Couldn't open this bot's chats.")
    } else {
      expect(toast.error).not.toHaveBeenCalled()
    }
  }
)
