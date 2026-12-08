// @vitest-environment happy-dom
// A shared agent's row from the moment Accept lands, through the window's real wiring: main's published
// state → the shared host catalog → the bot host listing → the Bots section's entries.
import { act, cleanup, render, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../shared/bot-types'
import type { SharedBotHostsState, SharedBotHostView } from '../../../shared/bots/shared-bot-hosts'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../shared/execution-host/execution-host'
import type { FolderWorkspace } from '../../../shared/folder-workspaces/folder-workspace-types'
import { installSharedBotHostCatalog } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { getHostKeyedBotSidebarEntries } from '@/components/bots/bot-sidebar-entry-keys'
import { SharedBotPendingPage } from '@/components/bots/SharedBotPendingPage'
import RightSidebar from '@/components/right-sidebar/RightSidebar'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { TooltipProvider } from '@/components/ui/tooltip'
import { activateAndRevealFolderWorkspace } from './workspace/activation/worktree-activation'
import { makePendingWorktreeCreation } from './workspace/creation/pending-worktree-creation.test-fixture'
import { openBotHomeTab } from './bot-catalog'
import { RUNTIME_PROTOCOL_VERSION } from '../../../shared/remote-runtime/protocol/protocol-version'
import { clearRuntimeCompatibilityCache } from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import { structuredAgentSessionDraftScopeKey } from '@/components/native-chat/drafts/native-chat-draft-scope'
import {
  readNativeChatDraftCache,
  writeNativeChatDraftCache
} from '@/components/native-chat/drafts/native-chat-draft-views'
import { useAppStore } from '@/store'
import { openBotFromSidebar, openBotHomePanelFromSidebar } from '@/components/bots/BotRow'
import { useRightSidebarTabRouting } from '@/components/right-sidebar/activity-bar/use-right-sidebar-tab-routing'
import {
  publishBots,
  readBotHostIds,
  readBots,
  readHostBots,
  setBotHostListing
} from './bot-catalog-snapshot'
import { refreshBotHost } from './bot-host-refresh'
import { readBotHostDown } from './bot-host-views'
import { withKeptBotHomes } from './bot-host-kept-homes'
import { installBotHostListing } from './bot-host-listing'
import {
  endSharedBotPendingOpen,
  readSharedBotPendingOpen,
  rememberSharedBotOpen
} from './shared-bot-pending-open'

const HOST = toRuntimeExecutionHostId('shared-env')
const ACCEPTED_AT = 10_000

// What main publishes once the cloud took Accept (202 queued; shared-bot-hosts-accept.test.ts): the
// invite is gone, and the agent is listed in its place, connecting.
const accepted: SharedBotHostView = {
  environmentId: 'shared-env',
  shareId: 'share-1',
  botId: 'bot-1',
  botName: 'Ivy',
  ownerName: 'Jinwoo Hong',
  link: 'unpaired',
  accepting: true,
  placedAt: ACCEPTED_AT,
  agentCard: { mascot: 'H1' },
  holds: false,
  held: []
}

function bot(id: string, overrides: Partial<Bot> = {}): Bot {
  return {
    id,
    name: id,
    hostId: LOCAL_EXECUTION_HOST_ID,
    folder: id,
    folderWorkspaceId: `fw-${id}`,
    agent: 'claude',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: null,
    createdAt: 1,
    updatedAt: 1,
    ...overrides
  }
}

// The teammate's own agents, made before the Accept.
const own = [bot('mine-a', { createdAt: 5_000 }), bot('mine-b', { createdAt: 6_000 })]
const ownHomes: FolderWorkspace[] = own.map((entry) => ({
  id: entry.folderWorkspaceId,
  name: entry.name,
  folderPath: `/bots/${entry.folder}`,
  executionHostId: LOCAL_EXECUTION_HOST_ID,
  projectGroupId: 'bots',
  sortOrder: 0,
  linkedTask: null,
  comment: '',
  isArchived: false,
  isUnread: false,
  isPinned: false,
  lastActivityAt: 0,
  createdAt: 0,
  updatedAt: 0
}))
// The host's own listing of the agent: its real home, made long before the share.
const hostIvy = bot('bot-1', { name: 'Ivy', folderWorkspaceId: 'fw-host-ivy', createdAt: 1 })
const ANSWER = { threadReplies: false, webhooks: undefined }

const store = {
  getState: () => ({
    runtimeEnvironments: [],
    runtimeEnvironmentCatalogHydrated: true,
    folderWorkspaces: ownHomes,
    runtimeStatusByEnvironmentId: new Map()
  }),
  subscribe: () => () => {}
}

let publish: (state: SharedBotHostsState) => void = () => {}
const stops: (() => void)[] = []

/** The Bots section's rows as the sidebar lists them: key, name and home. */
function rows(): { key: string; name: string; home: string }[] {
  const bots = readBots()
  return getHostKeyedBotSidebarEntries(
    bots,
    [],
    withKeptBotHomes(ownHomes, readBotHostIds(), bots)
  ).flatMap((entry) =>
    entry.kind === 'bot' ? [{ key: entry.id, name: entry.bot.name, home: entry.home.id }] : []
  )
}

async function mainPublishes(state: SharedBotHostsState): Promise<void> {
  await act(async () => publish(state))
}

beforeEach(async () => {
  const saved = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    get length() {
      return saved.size
    },
    key: (index: number) => [...saved.keys()][index] ?? null,
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => saved.set(key, value),
    removeItem: (key: string) => saved.delete(key)
  })
  Reflect.set(window, 'api', {
    sharedBotHosts: {
      list: async () => ({ hosts: [], sharing: true, requests: [] }),
      onChanged: (listener: typeof publish) => {
        publish = listener
        return () => {}
      }
    }
  })
  await act(async () => {
    stops.push(installSharedBotHostCatalog())
  })
  stops.push(installBotHostListing(store, false))
  publishBots(own, ANSWER)
})

afterEach(() => {
  cleanup()
  endSharedBotPendingOpen()
  stops.splice(0).forEach((stop) => stop())
  setBotHostListing({
    hosts: [{ hostId: LOCAL_EXECUTION_HOST_ID, state: 'live' }],
    updateNeeded: []
  })
  publishBots([], ANSWER)
  Reflect.deleteProperty(window, 'api')
  vi.unstubAllGlobals()
})

describe('a shared agent right after Accept', () => {
  it('is listed at once from the share, connecting, in the invite’s place above the own agents', async () => {
    await mainPublishes({ hosts: [accepted], sharing: true, requests: [] })
    expect(readBotHostDown(HOST)).toBe('connecting')
    expect(rows().map((row) => row.key)).toEqual([`${HOST}/bot-1`, 'local/mine-b', 'local/mine-a'])
    expect(readHostBots(HOST)).toEqual([
      expect.objectContaining({ id: 'bot-1', name: 'Ivy', hostId: HOST, avatar: 'mascot:H1' })
    ])
  })

  it('is replaced in place by the host’s own row: one row, same key, same slot', async () => {
    await mainPublishes({ hosts: [accepted], sharing: true, requests: [] })
    const before = rows()
    await mainPublishes({
      hosts: [{ ...accepted, link: 'live', accepting: false }],
      sharing: true,
      requests: []
    })
    publishBots([hostIvy], ANSWER, HOST)
    const after = rows()
    expect(after.map((row) => row.key)).toEqual(before.map((row) => row.key))
    expect(after.filter((row) => row.key === `${HOST}/bot-1`)).toEqual([
      // Its home is the host's, listed before the host's workspace list loads.
      { key: `${HOST}/bot-1`, name: 'Ivy', home: 'fw-host-ivy' }
    ])
  })

  it('keeps no place it was never given: a share accepted before sorts as its bot was made', async () => {
    // Accepted before, or on another device: no row of its own while it connects, so nothing jumps.
    await mainPublishes({
      hosts: [{ ...accepted, placedAt: undefined }],
      sharing: true,
      requests: []
    })
    expect(rows().map((row) => row.key)).toEqual(['local/mine-b', 'local/mine-a'])
    await mainPublishes({
      hosts: [{ ...accepted, placedAt: undefined, link: 'live', accepting: false }],
      sharing: true,
      requests: []
    })
    publishBots([hostIvy], ANSWER, HOST)
    expect(rows().map((row) => row.key)).toEqual(['local/mine-b', 'local/mine-a', `${HOST}/bot-1`])
  })

  it('shows as offline when the host can’t be reached', async () => {
    await mainPublishes({
      hosts: [{ ...accepted, link: 'offline', accepting: false }],
      sharing: true,
      requests: []
    })
    expect(readBotHostDown(HOST)).toBe('offline')
    expect(rows()[0]).toEqual(expect.objectContaining({ key: `${HOST}/bot-1`, name: 'Ivy' }))
  })

  it('leaves the owner’s own agents exactly as they were', async () => {
    // The owner's rows in full (each agent, its home, its place), and their order with no shared host.
    const entries = (): string =>
      JSON.stringify(
        getHostKeyedBotSidebarEntries(
          readHostBots(LOCAL_EXECUTION_HOST_ID),
          [],
          withKeptBotHomes(ownHomes, readBotHostIds(), readBots())
        )
      )
    const ownEntries = entries()
    const ownList = readHostBots(LOCAL_EXECUTION_HOST_ID)
    expect(rows().map((row) => row.key)).toEqual(['local/mine-b', 'local/mine-a'])
    await mainPublishes({ hosts: [accepted], sharing: true, requests: [] })
    await mainPublishes({
      hosts: [{ ...accepted, link: 'live', accepting: false }],
      sharing: true,
      requests: []
    })
    publishBots([hostIvy], ANSWER, HOST)
    expect(readHostBots(LOCAL_EXECUTION_HOST_ID)).toBe(ownList)
    expect(entries()).toBe(ownEntries)
    expect(JSON.stringify(rows().filter((row) => row.key.startsWith('local/')))).toBe(
      JSON.stringify([
        { key: 'local/mine-b', name: 'mine-b', home: 'fw-mine-b' },
        { key: 'local/mine-a', name: 'mine-a', home: 'fw-mine-a' }
      ])
    )
  })
})

describe('a click on it while it connects', () => {
  it('shows the chat’s loading cue, then opens the host’s own listing once it lands', async () => {
    await mainPublishes({ hosts: [accepted], sharing: true, requests: [] })
    const opened: Bot[] = []
    const open = vi.fn(async (listed: Bot) => {
      opened.push(listed)
      return true
    })
    const { container } = render(<SharedBotPendingPage />)
    act(() => {
      expect(rememberSharedBotOpen(readHostBots(HOST)[0], open)).toBe(true)
    })
    expect(container.querySelector('[data-native-chat-loading-cue]')).not.toBeNull()
    expect(open).not.toHaveBeenCalled()
    await mainPublishes({
      hosts: [{ ...accepted, link: 'live', accepting: false }],
      sharing: true,
      requests: []
    })
    await act(async () => publishBots([hostIvy], ANSWER, HOST))
    expect(opened.map((entry) => entry.folderWorkspaceId)).toEqual(['fw-host-ivy'])
    expect(container.querySelector('[data-shared-bot-pending-page]')).toBeNull()
  })

  it('never waits on the owner’s own agents: they open as they always did', () => {
    expect(rememberSharedBotOpen(own[0], vi.fn())).toBe(false)
  })

  it('gives visible creation the page and sidebar and forgets the shared agent before its host lists it', async () => {
    const workspaceId = 'repo-1::/repos/repo-1/main'
    useAppStore.setState({
      activeView: 'terminal',
      activeWorktreeId: workspaceId,
      rightSidebarOpen: false
    })
    await mainPublishes({ hosts: [accepted], sharing: true, requests: [] })
    const { container } = render(
      <ConfirmationDialogProvider>
        <TooltipProvider>
          <SharedBotPendingPage />
          <RightSidebar />
        </TooltipProvider>
      </ConfirmationDialogProvider>
    )
    const page = (): Element | null => container.querySelector('[data-shared-bot-pending-page]')
    act(() => {
      expect(openBotFromSidebar(readHostBots(HOST)[0], () => {})).toBe(true)
    })
    act(() => {
      useAppStore
        .getState()
        .beginPendingWorktreeCreation(makePendingWorktreeCreation({ loaderVisible: false }))
    })
    expect(page()).not.toBeNull()

    act(() => {
      useAppStore.getState().updatePendingWorktreeCreation('c1', { loaderVisible: true })
      useAppStore.getState().setRightSidebarOpen(true)
    })
    expect(readSharedBotPendingOpen()).toBeNull()
    expect(page()).toBeNull()
    expect(container.textContent).toContain('Available when the workspace is ready')
    act(() => {
      expect(openBotFromSidebar(readHostBots(HOST)[0], () => {})).toBe(false)
    })
    expect(readSharedBotPendingOpen()).toBeNull()

    act(() => {
      useAppStore.getState().setRightSidebarOpen(false)
      useAppStore.getState().removePendingWorktreeCreation('c1')
    })
    await mainPublishes({
      hosts: [{ ...accepted, link: 'live', accepting: false }],
      sharing: true,
      requests: []
    })
    await act(async () => publishBots([hostIvy], ANSWER, HOST))
    expect(page()).toBeNull()
    expect(useAppStore.getState()).toMatchObject({
      activeWorktreeId: workspaceId,
      activePendingCreationId: null
    })
  })

  it('ends on any navigation, a reselect of the page under it included', async () => {
    await mainPublishes({ hosts: [accepted], sharing: true, requests: [] })
    const { container } = render(<SharedBotPendingPage />)
    act(() => {
      expect(rememberSharedBotOpen(readHostBots(HOST)[0], vi.fn())).toBe(true)
    })
    expect(container.querySelector('[data-shared-bot-pending-page]')).not.toBeNull()
    // The same workspace again: nothing in the store changes, but the user went somewhere.
    act(() => {
      activateAndRevealFolderWorkspace('fw-mine-a', { executionHostId: LOCAL_EXECUTION_HOST_ID })
    })
    expect(container.querySelector('[data-shared-bot-pending-page]')).toBeNull()
  })

  it('settles when the host can’t be reached, or its list fails: the row says so as today', async () => {
    const { container } = render(<SharedBotPendingPage />)
    const page = (): Element | null => container.querySelector('[data-shared-bot-pending-page]')
    await mainPublishes({ hosts: [accepted], sharing: true, requests: [] })
    act(() => void rememberSharedBotOpen(readHostBots(HOST)[0], vi.fn()))
    expect(page()).not.toBeNull()
    await mainPublishes({
      hosts: [{ ...accepted, link: 'offline', accepting: false }],
      sharing: true,
      requests: []
    })
    expect(page()).toBeNull()

    await mainPublishes({ hosts: [accepted], sharing: true, requests: [] })
    act(() => void rememberSharedBotOpen(readHostBots(HOST)[0], vi.fn()))
    expect(page()).not.toBeNull()
    const listing = Promise.withResolvers<never>()
    Reflect.set(window.api, 'runtimeEnvironments', { call: () => listing.promise })
    await mainPublishes({
      hosts: [{ ...accepted, link: 'live', accepting: false }],
      sharing: true,
      requests: []
    })
    expect(page()).not.toBeNull()
    await act(async () => {
      const read = refreshBotHost(HOST)
      listing.reject(new Error('Synthetic host list failure'))
      await read
    })
    expect(page()).toBeNull()
  })
})

describe('opening it from anywhere while it connects', () => {
  it('waits the same way from the quick switcher or any other open', async () => {
    await mainPublishes({ hosts: [accepted], sharing: true, requests: [] })
    const { container } = render(<SharedBotPendingPage />)
    let opened = false
    await act(async () => {
      opened = await openBotHomeTab(readHostBots(HOST)[0])
    })
    expect(opened).toBe(true)
    expect(container.querySelector('[data-shared-bot-pending-page]')).not.toBeNull()
  })

  it('ends when the user picks a different right-panel tab, never when the open reveals Home', async () => {
    await mainPublishes({ hosts: [accepted], sharing: true, requests: [] })
    const { container } = render(<SharedBotPendingPage />)
    const page = (): Element | null => container.querySelector('[data-shared-bot-pending-page]')
    act(() => useAppStore.getState().setRightSidebarTab('explorer'))
    // The hover card's and collapsed preview's Home: remember the click, then reveal Home's panel.
    act(() => openBotHomePanelFromSidebar(readHostBots(HOST)[0], () => {}))
    expect(page()).not.toBeNull()
    const { result } = renderHook(() =>
      useRightSidebarTabRouting({
        visibleItems: (['explorer', 'checks'] as const).map((id) => ({
          id,
          icon: () => null,
          title: id,
          shortcut: ''
        })),
        isBotPage: false,
        activeFolderWorkspaceKey: null,
        pluginSystemEnabled: false,
        pluginFetchStatus: 'ready',
        installedPluginTabKeys: new Set()
      })
    )
    act(() => result.current.selectActivityTab(result.current.effectiveTab, false))
    expect(page()).not.toBeNull()
    const other = result.current.effectiveTab === 'explorer' ? 'checks' : 'explorer'
    act(() => result.current.selectActivityTab(other, false))
    expect(page()).toBeNull()
  })
})

describe('the hand-off once the host lists it', () => {
  const hostHome = { ...ownHomes[0], id: 'fw-host-ivy', name: 'Ivy', executionHostId: HOST }
  async function clickThenList(leave?: 'navigate' | 'creation'): Promise<string | null> {
    useAppStore.setState({ folderWorkspaces: ownHomes })
    act(() => {
      activateAndRevealFolderWorkspace('fw-mine-a', { executionHostId: LOCAL_EXECUTION_HOST_ID })
    })
    const started = Promise.withResolvers<void>()
    const held = Promise.withResolvers<void>()
    const opened = Promise.withResolvers<boolean>()
    useAppStore.setState({
      fetchFolderWorkspaces: async () => {
        useAppStore.setState({ folderWorkspaces: [...ownHomes, hostHome] })
      }
    })
    clearRuntimeCompatibilityCache()
    Reflect.set(window.api, 'runtimeEnvironments', {
      call: async ({ method }: { method: string }) => {
        if (method === 'status.get') {
          return { id: 's', ok: true, result: { protocolVersion: RUNTIME_PROTOCOL_VERSION } }
        }
        if (method === 'bots.chat.open') {
          started.resolve()
          await held.promise
          throw new Error('Synthetic host Home open failure')
        }
        return { id: 'r', ok: true, result: { bots: [hostIvy] } }
      }
    })
    await mainPublishes({ hosts: [accepted], sharing: true, requests: [] })
    act(() => {
      expect(
        rememberSharedBotOpen(readHostBots(HOST)[0], (listed, current) => {
          const opening = openBotHomeTab(listed, { current })
          opened.resolve(opening)
          return opening
        })
      ).toBe(true)
    })
    await mainPublishes({
      hosts: [{ ...accepted, link: 'live', accepting: false }],
      sharing: true,
      requests: []
    })
    await act(async () => publishBots([hostIvy], ANSWER, HOST))
    await started.promise
    expect(useAppStore.getState().activeWorktreeId).toBe('folder:fw-mine-a')
    if (leave === 'navigate') {
      act(() => {
        activateAndRevealFolderWorkspace('fw-mine-b', { executionHostId: LOCAL_EXECUTION_HOST_ID })
      })
    } else if (leave === 'creation') {
      act(() => {
        const state = useAppStore.getState()
        state.beginPendingWorktreeCreation(makePendingWorktreeCreation())
        state.removePendingWorktreeCreation('c1')
      })
    }
    await act(async () => {
      held.resolve()
      expect(await opened.promise).toBe(leave === undefined)
    })
    return useAppStore.getState().activeWorktreeId
  }

  afterEach(() => {
    useAppStore.setState({
      folderWorkspaces: [],
      fetchFolderWorkspaces: useAppStore.getInitialState().fetchFolderWorkspaces
    })
    clearRuntimeCompatibilityCache()
  })

  it('opens the agent when the user waited', async () => {
    expect(await clickThenList()).toBe('folder:fw-host-ivy')
  })

  it('never pulls the user back once they went elsewhere', async () => {
    expect(await clickThenList('navigate')).toBe('folder:fw-mine-b')
  })

  it('never activates the listed agent if creation owned the surface while its hand-off was in flight', async () => {
    expect(await clickThenList('creation')).toBe('folder:fw-mine-a')
  })

  it('preserves a draft when a still-connecting shared agent opens its Home chat', async () => {
    const sharedSessionId = 'shared-home-chat'
    const draftScope = structuredAgentSessionDraftScopeKey(sharedSessionId)
    clearRuntimeCompatibilityCache()
    writeNativeChatDraftCache(draftScope, '')
    useAppStore.setState({ folderWorkspaces: [...ownHomes, hostHome] })
    useAppStore.getState().createUnifiedTab('folder:fw-host-ivy', 'agent-session', {
      entityId: sharedSessionId,
      label: 'Home',
      activate: false
    })
    Reflect.set(window.api, 'runtimeEnvironments', {
      call: async ({ method }: { method: string }) => {
        if (method === 'status.get') {
          return { id: 's', ok: true, result: { protocolVersion: RUNTIME_PROTOCOL_VERSION } }
        }
        if (method === 'bots.chat.open') {
          return { id: 'r', ok: true, result: { sessionId: sharedSessionId } }
        }
        if (method === 'bots.list') {
          return { id: 'r', ok: true, result: { bots: [hostIvy] } }
        }
        return { id: 'r', ok: true, result: {} }
      }
    })
    await mainPublishes({ hosts: [accepted], sharing: true, requests: [] })
    await act(
      async () => void (await openBotHomeTab(readHostBots(HOST)[0], { draft: 'Follow up on PR' }))
    )
    await mainPublishes({
      hosts: [{ ...accepted, link: 'live', accepting: false }],
      sharing: true,
      requests: []
    })
    await act(async () => publishBots([hostIvy], ANSWER, HOST))
    try {
      await vi.waitFor(() => {
        expect(readNativeChatDraftCache(draftScope)).toBe('Follow up on PR')
      })
      expect(useAppStore.getState().activeWorktreeId).toBe('folder:fw-host-ivy')
    } finally {
      writeNativeChatDraftCache(draftScope, '')
      clearRuntimeCompatibilityCache()
    }
  })
})

describe('a click on a shared agent that isn’t connecting for the first time', () => {
  it('does what it does today on an offline row: nothing is remembered', async () => {
    await mainPublishes({
      hosts: [{ ...accepted, link: 'offline', accepting: false }],
      sharing: true,
      requests: []
    })
    expect(rememberSharedBotOpen(readHostBots(HOST)[0], vi.fn())).toBe(false)
  })

  it('does what it does today on a row kept from an earlier session, even while connecting', async () => {
    localStorage.setItem(
      `orca.bots.pairedHostList.v2:${HOST}`,
      JSON.stringify({ pairing: 'share|share-1', bots: [hostIvy], threadReplies: false })
    )
    await mainPublishes({ hosts: [accepted], sharing: true, requests: [] })
    expect(readHostBots(HOST).map((entry) => entry.folderWorkspaceId)).toEqual(['fw-host-ivy'])
    expect(rememberSharedBotOpen(readHostBots(HOST)[0], vi.fn())).toBe(false)
  })
})
