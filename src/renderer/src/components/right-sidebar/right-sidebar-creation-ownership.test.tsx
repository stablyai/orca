// @vitest-environment happy-dom
import { StrictMode } from 'react'
import { act, cleanup, fireEvent, render, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import type { Bot } from '../../../../shared/bot-types'
import { mascotAvatar } from '../../../../shared/bot-avatar'
import type * as botWorkspace from '@/components/bots/bot-workspace'
import { makePendingWorktreeCreation } from '@/lib/workspace/creation/pending-worktree-creation.test-fixture'
import { defaultFileSearchState } from '@/store/slices/editor/search/file-search-state'
import { TooltipProvider } from '@/components/ui/tooltip'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'

// Keep Explorer real for the Search case. Stub the remaining lazy panel bodies and their data.
vi.mock('./right-sidebar-panel-content', async () => {
  const { default: FileExplorer } = await import('./file-explorer/panel/FileExplorer')
  return {
    RightSidebarPanelContent: ({ effectiveTab }: { effectiveTab: string }) => (
      <div data-testid="panel" data-tab={effectiveTab}>
        {effectiveTab === 'explorer' && <FileExplorer />}
      </div>
    )
  }
})

const bots = vi.hoisted(() => new Map<string, Bot>())
vi.mock('@/components/bots/bot-workspace', async (importOriginal) => ({
  ...(await importOriginal<typeof botWorkspace>()),
  useBotForWorkspace: (workspaceId: string | null) =>
    (workspaceId && bots.get(workspaceId)) || null,
  useBotGroupForWorkspace: () => null
}))
// Every bot needs its owner twice, so a leaked bot shows on the closed toggle and the Home tab.
vi.mock('@/components/bots/use-bot-now', () => ({
  useBotNow: () => ({ needs: [], needsYou: [], working: [] }),
  useBotNeedsYouCount: (bot: unknown) => (bot ? 2 : 0)
}))
vi.mock('@/components/bots/use-bot-group-members', () => ({ useBotGroupMembers: () => [] }))
const rpc = vi.hoisted(() => vi.fn())
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: rpc }))

import RightSidebar from './RightSidebar'
import { RightSidebarToggle } from '@/app-shell/chrome/RightSidebarToggle'
import { resetBotPanelMemoryForTests } from '../bots/use-bot-panel-memory'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import {
  makeGroup,
  makeRepo,
  makeUnifiedTab
} from '../worktree-jump/worktree-jump-palette-test-fixtures'
import {
  noteOrchestrationSessionWorkersChanged,
  rereadOrchestrationSessionWorkersOnNewRow,
  useOrchestrationSessionsWorkers
} from '@/lib/orchestration-session-workers'
import { useVisibleReviewRefreshReporting } from '@/store/slices/hosted-review/refresh/use-visible-review-refresh-reporting'

const NORMAL = 'repo-1::/repos/repo-1/main'
const NEW = 'repo-1::/repos/repo-1/new'
const BOT_HOME = 'folder:bot-home'
const OTHER_BOT_HOME = 'folder:other-bot-home'
const CLOSED_KEY = 'orca.bots.panelClosed'
const BOT_TABS = ['bot-activity', 'bot-connectors', 'bot-chats']
const GENERIC_TABS = ['explorer', 'vault', 'source-control', 'checks']

function bot(id: string, home: string): Bot {
  const folderWorkspaceId = home.slice('folder:'.length)
  return {
    id,
    name: id,
    hostId: 'local',
    folder: folderWorkspaceId,
    folderWorkspaceId,
    agent: 'codex',
    avatar: mascotAvatar('G1'),
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: null,
    createdAt: 0,
    updatedAt: 0
  }
}

function pending(
  patch?: Parameters<typeof makePendingWorktreeCreation>[0]
): AppState['pendingWorktreeCreations'] {
  return { c1: makePendingWorktreeCreation(patch) }
}

const startCreation = (patch?: Parameters<typeof pending>[0]): void =>
  useAppStore.setState({ activePendingCreationId: 'c1', pendingWorktreeCreations: pending(patch) })
// What removePendingWorktreeCreation leaves for the selected creation.
const cancelCreation = (): void =>
  useAppStore.setState({ activePendingCreationId: null, pendingWorktreeCreations: {} })
// setActiveWorktree's one write at handoff.
const finishCreation = (): void =>
  useAppStore.setState({
    activeWorktreeId: NEW,
    activePendingCreationId: null,
    pendingWorktreeCreations: {}
  })
const visit = (worktreeId: string): void => {
  useAppStore.getState().setActiveWorktree(worktreeId)
}

function Shell(): React.JSX.Element {
  return (
    <ConfirmationDialogProvider>
      <TooltipProvider>
        <div data-testid="toggle">
          <RightSidebarToggle />
        </div>
        <WorkspaceSidebar />
      </TooltipProvider>
    </ConfirmationDialogProvider>
  )
}

function WorkspaceSidebar(): React.JSX.Element | null {
  return useAppStore((s) => s.activeView) === 'settings' ? null : <RightSidebar />
}

function view(container: HTMLElement) {
  return {
    open: useAppStore.getState().rightSidebarOpen,
    tabs: [...container.querySelectorAll('[data-activity-item-id]')].map((node) =>
      node.getAttribute('data-activity-item-id')
    ),
    placeholder: container.textContent?.includes('Available when the workspace is ready') ?? false,
    panelTab: container.querySelector('[data-testid="panel"]')?.getAttribute('data-tab') ?? null,
    toggle: container.querySelector('[data-testid="toggle"] button')?.getAttribute('aria-label')
  }
}

function clickTab(container: HTMLElement, id: string): void {
  const tab = container.querySelector(`[data-activity-item-id="${id}"]`)
  if (!tab) {
    throw new Error(`Missing sidebar tab ${id}`)
  }
  fireEvent.click(tab)
}

/** Committed state after the update's microtasks, before any macrotask: an ordering proxy for first paint. */
async function afterMicrotasks(update: () => void): Promise<void> {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', false)
  let macrotaskRan = false
  const timer = setTimeout(() => (macrotaskRan = true), 0)
  try {
    update()
    for (let i = 0; i < 20; i += 1) {
      await Promise.resolve()
    }
    expect(macrotaskRan).toBe(false)
  } finally {
    clearTimeout(timer)
    vi.unstubAllGlobals()
  }
}

const step = (update: () => void): void => act(update)

let setItem: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
  resetBotPanelMemoryForTests()
  window.localStorage.clear()
  bots.clear()
  bots.set(BOT_HOME, bot('bot-1', BOT_HOME))
  bots.set(OTHER_BOT_HOME, bot('bot-2', OTHER_BOT_HOME))
  // Side placement lists every tab without measuring the strip.
  useAppStore.setState({
    activeView: 'terminal',
    activityBarPosition: 'side',
    activeWorktreeId: NORMAL,
    rightSidebarOpen: false
  })
  setItem = vi.spyOn(window.localStorage, 'setItem')
  rpc.mockReset()
  rpc.mockImplementation(() => new Promise(() => {}))
})

afterEach(() => {
  stops.splice(0).forEach((stop) => stop())
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/** Every open/closed change from here on, whoever makes it. */
function trackOpen(): boolean[] {
  const changes: boolean[] = []
  const stop = useAppStore.subscribe((state, previous) => {
    if (state.rightSidebarOpen !== previous.rightSidebarOpen) {
      changes.push(state.rightSidebarOpen)
    }
  })
  stops.push(stop)
  return changes
}
const stops: (() => void)[] = []

function closedWrites(): number {
  return setItem.mock.calls.filter(([key]) => key === CLOSED_KEY).length
}

/** A normal workspace with its panel closed, then a bot page, whose panel opens as remembered. */
function renderOnBotPage(): HTMLElement {
  const { container } = render(<Shell />)
  step(() => visit(BOT_HOME))
  expect(view(container)).toMatchObject({ open: true, panelTab: 'bot-activity' })
  expect(view(container).tabs).toEqual(expect.arrayContaining(BOT_TABS))
  return container
}

describe('right sidebar while a worktree is created from a bot page', () => {
  it('shows the generic panel from before bots, settled before the next macrotask', async () => {
    const container = renderOnBotPage()
    setItem.mockClear()

    await afterMicrotasks(startCreation)

    expect(useAppStore.getState().activeWorktreeId).toBe(BOT_HOME)
    const closed = view(container)
    expect(closed.open).toBe(false)
    expect(closed.toggle).toBe('Toggle right sidebar')
    expect(closed.tabs.filter((id) => id !== null && BOT_TABS.includes(id))).toEqual([])

    // Opened during creation: generic tabs around the placeholder, nothing remembered for the bot.
    step(() => useAppStore.getState().toggleRightSidebar())
    const opened = view(container)
    expect(opened.open).toBe(true)
    expect(opened.placeholder).toBe(true)
    expect(opened.panelTab).toBeNull()
    expect(opened.tabs).toEqual(GENERIC_TABS)
    expect(closedWrites()).toBe(0)
  })

  it('keeps a creation-time toggle as the generic choice on success', () => {
    const container = renderOnBotPage()
    step(startCreation)
    step(() => useAppStore.getState().toggleRightSidebar())
    step(finishCreation)
    expect(view(container)).toMatchObject({ open: true, placeholder: false, panelTab: 'explorer' })
    expect(closedWrites()).toBe(0)
  })

  it('keeps the generic panel on success without a toggle', () => {
    const container = renderOnBotPage()
    step(startCreation)
    step(finishCreation)
    expect(view(container).open).toBe(false)
  })

  it('reapplies the bot remembered panel on cancel; the creation-time toggle stays generic', () => {
    const container = renderOnBotPage()
    step(startCreation)
    step(() => useAppStore.getState().toggleRightSidebar()) // generic: closed -> open
    step(() => useAppStore.getState().toggleRightSidebar()) // generic: open -> closed
    step(() => useAppStore.getState().toggleRightSidebar()) // generic: closed -> open
    step(cancelCreation)
    expect(view(container)).toMatchObject({ open: true, panelTab: 'bot-activity' })
    expect(closedWrites()).toBe(0)

    // Leaving bots puts back the creation-time choice, now the generic one.
    step(() => visit(NORMAL))
    expect(view(container).open).toBe(true)
  })

  it('reapplies a bot remembered closed panel on cancel', () => {
    const { container } = render(<Shell />)
    step(() => useAppStore.setState({ rightSidebarOpen: true }))
    window.localStorage.setItem(CLOSED_KEY, JSON.stringify(['bot-1']))
    step(() => visit(BOT_HOME))
    expect(view(container).open).toBe(false)
    step(startCreation) // generic was open
    expect(view(container).open).toBe(true)
    step(cancelCreation)
    expect(view(container).open).toBe(false)
  })

  it('changes nothing for a creation cancelled in the same update', () => {
    const container = renderOnBotPage()
    setItem.mockClear()
    const changes = trackOpen()
    step(() => {
      startCreation()
      cancelCreation()
    })
    expect(view(container)).toMatchObject({ open: true, panelTab: 'bot-activity' })
    expect(changes).toEqual([])
    expect(closedWrites()).toBe(0)
  })

  it('lets a toggle made with the creation start win', () => {
    const container = renderOnBotPage()
    step(() => {
      startCreation()
      useAppStore.getState().toggleRightSidebar() // The creation surface owns this request.
    })
    expect(view(container).open).toBe(false)
    expect(closedWrites()).toBe(0)
    step(cancelCreation)
    expect(view(container).open).toBe(true)
  })

  it.each([false, true])(
    'keeps a batched creation toggle generic with the bot open = %s',
    (open) => {
      useAppStore.setState({ rightSidebarOpen: open })
      if (!open) {
        window.localStorage.setItem(CLOSED_KEY, JSON.stringify(['bot-1']))
      }
      const { container } = render(<Shell />)
      step(() => visit(BOT_HOME))
      setItem.mockClear()
      step(startCreation)

      step(() => {
        fireEvent.click(within(within(container).getByTestId('toggle')).getByRole('button'))
        cancelCreation()
      })
      expect(view(container)).toMatchObject({ open, placeholder: false })
      expect(closedWrites()).toBe(0)

      step(() => useAppStore.setState({ activeView: 'settings' }))
      step(() => visit(NORMAL))
      step(() => useAppStore.setState({ activeView: 'terminal' }))
      expect(view(container).open).toBe(!open)
      step(() => visit(BOT_HOME))
      expect(view(container).open).toBe(open)
    }
  )

  it('preserves the generic choice when a creation route and cancel share a commit', () => {
    const container = renderOnBotPage()
    step(() => {
      startCreation()
      useAppStore.getState().showRightSidebarFiles()
      cancelCreation()
    })
    expect(view(container)).toMatchObject({ open: true, panelTab: 'bot-activity' })
    step(() => visit(NORMAL))
    expect(view(container).open).toBe(true)
    expect(closedWrites()).toBe(0)
  })

  it('remembers a deliberate Bot toggle after cancel even when a creation route shares the commit', () => {
    const container = renderOnBotPage()
    step(() => {
      startCreation()
      useAppStore.getState().setRightSidebarTab('vault')
      cancelCreation()
      useAppStore.getState().toggleRightSidebar()
    })
    expect(view(container).open).toBe(false)
    expect(window.localStorage.getItem(CLOSED_KEY)).toBe('["bot-1"]')

    step(() => useAppStore.getState().showRightSidebarFiles())
    expect(view(container).open).toBe(true)
    expect(window.localStorage.getItem(CLOSED_KEY)).toBe('["bot-1"]')
    step(() => visit(NORMAL))
    step(() => visit(BOT_HOME))
    expect(view(container).open).toBe(false)
  })

  it('keeps the generic panel through a selected error and retry, and the bot one after error-and-back', () => {
    const container = renderOnBotPage()
    step(startCreation)
    step(() => startCreation({ status: 'error', loaderVisible: false }))
    expect(view(container).open).toBe(false)
    // Retry reselects the same creation.
    step(() => startCreation())
    expect(view(container).open).toBe(false)
    // An unselected error returns the user to the bot page.
    step(() => useAppStore.setState({ activePendingCreationId: null }))
    expect(view(container)).toMatchObject({ open: true, panelTab: 'bot-activity' })
    // Retry after going back, then cancel.
    step(() => startCreation())
    expect(view(container).open).toBe(false)
    step(cancelCreation)
    expect(view(container).open).toBe(true)
    expect(closedWrites()).toBe(0)
  })

  it('returns to the bot remembered tab after cancel, despite a generic pick during creation', () => {
    const container = renderOnBotPage()
    clickTab(container, 'bot-chats')
    expect(view(container).panelTab).toBe('bot-chats')
    step(startCreation)
    step(() => useAppStore.getState().toggleRightSidebar())
    const rememberedTabs = useAppStore.getState().rightSidebarTabByWorktree
    step(() => {
      clickTab(container, 'explorer')
      cancelCreation()
    })
    expect(view(container)).toMatchObject({ open: true, placeholder: false, panelTab: 'bot-chats' })
    expect(useAppStore.getState().rightSidebarTabByWorktree).toBe(rememberedTabs)

    step(() => useAppStore.setState({ activeView: 'settings' }))
    expect(view(container).panelTab).toBeNull()
    step(() => useAppStore.setState({ activeView: 'terminal' }))
    expect(view(container)).toMatchObject({ open: true, placeholder: false, panelTab: 'bot-chats' })

    // No click after cancel: the bot's tab memory is unchanged across a visit away and back.
    step(() => visit(NORMAL))
    step(() => visit(BOT_HOME))
    expect(view(container)).toMatchObject({ open: true, panelTab: 'bot-chats' })

    // A Files click after cancel opens the bot's own files and is remembered as usual.
    clickTab(container, 'explorer')
    expect(view(container).panelTab).toBe('explorer')
    expect(useAppStore.getState().rightSidebarTabByWorktree[BOT_HOME]).toBe('explorer')
    expect(useAppStore.getState().activeWorktreeId).toBe(BOT_HOME)
    step(() => visit(NORMAL))
    step(() => visit(BOT_HOME))
    expect(view(container).panelTab).toBe('explorer')
    step(() => visit(OTHER_BOT_HOME))
    expect(view(container).panelTab).toBe('bot-activity')
    step(() => visit(BOT_HOME))
    expect(view(container).panelTab).toBe('explorer')
  })

  it('does not save the Bot fallback tab when cancelling with a creation route', () => {
    visit(BOT_HOME)
    startCreation()
    const { container } = render(<Shell />)
    step(() => {
      useAppStore.getState().showRightSidebarFiles()
      cancelCreation()
    })
    expect(view(container)).toMatchObject({ open: true, panelTab: 'bot-activity' })
    expect(useAppStore.getState().rightSidebarTabByWorktree[BOT_HOME]).toBeUndefined()
    clickTab(container, 'bot-chats')
    expect(useAppStore.getState().rightSidebarTabByWorktree[BOT_HOME]).toBe('bot-chats')
  })

  it('returns to the bot remembered tab after retry then cancel, and after error then back', () => {
    const container = renderOnBotPage()
    clickTab(container, 'bot-chats')
    step(startCreation)
    step(() => useAppStore.getState().toggleRightSidebar())
    step(() => startCreation({ status: 'error', loaderVisible: false }))
    expect(view(container)).toMatchObject({ open: true, placeholder: true, panelTab: null })
    step(() => useAppStore.getState().showRightSidebarFiles())
    // Retry, then cancel.
    step(() => startCreation())
    step(cancelCreation)
    expect(view(container)).toMatchObject({ open: true, placeholder: false, panelTab: 'bot-chats' })

    // An error the user leaves (unselected) puts the bot page back with its own tab.
    step(() => startCreation({ status: 'error', loaderVisible: false }))
    expect(view(container).placeholder).toBe(true)
    step(() => useAppStore.setState({ activePendingCreationId: null }))
    expect(view(container)).toMatchObject({ open: true, placeholder: false, panelTab: 'bot-chats' })
    expect(closedWrites()).toBe(0)
  })
})

describe('right sidebar memory across its unmount (Settings and other full pages)', () => {
  it('does not persist an open-state correction when StrictMode replays the mount', () => {
    visit(BOT_HOME)
    const { container } = render(
      <StrictMode>
        <Shell />
      </StrictMode>
    )
    expect(view(container)).toMatchObject({ open: true, panelTab: 'bot-activity' })
    expect(closedWrites()).toBe(0)
    expect(window.localStorage.getItem(CLOSED_KEY)).toBeNull()
  })

  it('puts back the panel from before bots after Settings, then a normal workspace', () => {
    const first = render(<Shell />)
    step(() => visit(BOT_HOME))
    expect(useAppStore.getState().rightSidebarOpen).toBe(true)
    first.unmount()
    step(() => visit(NORMAL))
    const { container } = render(<Shell />)
    expect(view(container).open).toBe(false)
  })

  it('carries the before-bots panel through another bot, then out', () => {
    const first = render(<Shell />)
    step(() => visit(BOT_HOME))
    first.unmount()
    window.localStorage.setItem(CLOSED_KEY, JSON.stringify(['bot-2']))
    step(() => visit(OTHER_BOT_HOME))
    const { container } = render(<Shell />)
    expect(view(container).open).toBe(false)
    step(() => visit(NORMAL))
    expect(view(container).open).toBe(false)
  })

  it('creates from a bot page after Settings with the panel from before bots', () => {
    const first = render(<Shell />)
    step(() => visit(BOT_HOME))
    first.unmount()
    const { container } = render(<Shell />)
    expect(view(container).open).toBe(true)
    step(startCreation)
    expect(view(container).open).toBe(false)
  })
})

describe('right sidebar outside bots', () => {
  it('keeps an ordinary workspace panel as it was through create and cancel', () => {
    const { container } = render(<Shell />)
    step(() => useAppStore.getState().toggleRightSidebar())
    const changes = trackOpen()
    step(startCreation)
    expect(view(container)).toMatchObject({ open: true, placeholder: true })
    step(cancelCreation)
    expect(view(container)).toMatchObject({ open: true, placeholder: false, panelTab: 'explorer' })
    step(() => visit(NEW))
    expect(view(container).open).toBe(true)
    expect(changes).toEqual([])
    expect(closedWrites()).toBe(0)
  })

  it.each([false, true])('keeps Search through cancel (saved view: %s)', async (saved) => {
    vi.stubGlobal('api', {
      fs: {
        onFsChanged: () => () => {},
        listFiles: async () => [],
        cancelListFiles: async () => undefined,
        search: async () => ({ files: [], totalMatches: 0, truncated: false }),
        cancelSearch: async () => undefined
      },
      gh: {}
    })
    useAppStore.setState({
      repos: [makeRepo()],
      worktreesByRepo: {
        'repo-1': [makeWorktree({ id: NORMAL, repoId: 'repo-1', path: '/repos/repo-1/main' })]
      }
    })
    if (saved) {
      useAppStore.setState({
        rightSidebarExplorerView: 'search',
        rightSidebarExplorerViewByWorktree: { [NORMAL]: 'search' },
        fileSearchStateByWorktree: {
          [NORMAL]: {
            ...defaultFileSearchState(),
            active: true,
            query: 'saved search',
            seedRequestId: 1,
            seedKind: 'query'
          }
        }
      })
    }
    const { container } = render(<Shell />)
    step(() => useAppStore.getState().toggleRightSidebar())
    const root = within(container)
    const searchInput = () => root.getByRole<HTMLInputElement>('combobox', { name: 'Search files' })
    const expectRestoredSearch = (): void => {
      if (saved) {
        expect(searchInput().value).toBe('saved search')
      } else {
        expect(root.queryByRole('combobox', { name: 'Search files' })).toBeNull()
        expect(
          root.getByRole('button', { name: 'Search files' }).getAttribute('aria-expanded')
        ).toBe('false')
        expect(useAppStore.getState().fileSearchStateByWorktree[NORMAL]).toBeUndefined()
      }
    }
    if (saved) {
      expect(searchInput().value).toBe('saved search')
    }
    const ready = Promise.withResolvers<void>()
    const reveal = ready.promise.then(() =>
      useAppStore.getState().revealInExplorer(NORMAL, '/repos/repo-1/main/src')
    )
    step(startCreation)
    step(() => useAppStore.getState().showRightSidebarSearch({ query: 'creation only' }))
    expect(view(container).placeholder).toBe(true)
    await act(async () => {
      ready.resolve()
      await reveal
    })
    step(cancelCreation)
    const s = useAppStore.getState()
    expect(view(container)).toMatchObject({ placeholder: false, panelTab: 'explorer' })
    expect(s.activeWorktreeId).toBe(NORMAL)
    expect(s.rightSidebarExplorerView).toBe('files')
    expect(s.rightSidebarExplorerViewByWorktree[NORMAL]).toBe(saved ? 'search' : undefined)
    expect(s.pendingExplorerReveal).toBeNull()
    expectRestoredSearch()
    step(() => visit(NORMAL))
    expectRestoredSearch()
    expect(useAppStore.getState().rightSidebarExplorerView).toBe(saved ? 'search' : 'files')
  })

  it('keeps instant folder creation, which shows no creation surface, on the active workspace', () => {
    const container = renderOnBotPage()
    step(() => startCreation({ loaderVisible: false }))
    expect(view(container)).toMatchObject({ open: true, panelTab: 'bot-activity' })
  })

  it('drops the prior chat Activity tab and its worker reads while creating', async () => {
    const group = makeGroup(NORMAL, ['tab-1'])
    useAppStore.setState({
      groupsByWorktree: { [NORMAL]: [group] },
      activeGroupIdByWorktree: { [NORMAL]: group.id },
      unifiedTabsByWorktree: {
        [NORMAL]: [
          {
            ...makeUnifiedTab('tab-1', NORMAL, 'session-ordinary', 'Chat'),
            contentType: 'agent-session',
            agentSessionAgent: 'claude',
            label: 'Chat'
          }
        ]
      }
    })
    const result = {
      workers: [{ dispatchId: 'd1', title: 'Worker', state: 'done', liveness: 'exited' }],
      workerNotices: true
    }
    rpc.mockResolvedValue(result)
    const { container } = render(<Shell />)
    step(() => useAppStore.getState().toggleRightSidebar())
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(view(container).tabs).toContain('bot-activity')

    const inFlight = Promise.withResolvers<typeof result>()
    rpc.mockClear().mockReturnValueOnce(inFlight.promise)
    noteOrchestrationSessionWorkersChanged(null, 'session-ordinary')
    noteOrchestrationSessionWorkersChanged(null, 'session-ordinary')
    step(startCreation)
    expect(view(container).tabs).toEqual(GENERIC_TABS)
    noteOrchestrationSessionWorkersChanged(null, 'session-ordinary')
    await act(async () => {
      inFlight.resolve(result)
    })
    expect(rpc).toHaveBeenCalledTimes(1)

    step(cancelCreation)
    expect(view(container).tabs).toContain('bot-activity')
    expect(rpc).toHaveBeenCalledTimes(2)
  })

  it('keeps the independently subscribed chat transcript reread', async () => {
    const target = { kind: 'local' } as const
    const ids = ['session-transcript']
    function ChatViewer(): null {
      useOrchestrationSessionsWorkers(target, ids, { visible: false })
      return null
    }
    const inFlight = Promise.withResolvers<{ workers: [] }>()
    rpc.mockReturnValueOnce(inFlight.promise).mockResolvedValue({ workers: [] })
    render(<ChatViewer />)
    step(startCreation)
    rereadOrchestrationSessionWorkersOnNewRow(target, ids[0])
    rereadOrchestrationSessionWorkersOnNewRow(target, ids[0])
    await act(async () => {
      inFlight.resolve({ workers: [] })
    })
    expect(rpc).toHaveBeenCalledTimes(2)
  })

  it('reports Checks visibility on creation and cancel, with no report for progress', () => {
    function Reporter(): null {
      useVisibleReviewRefreshReporting()
      return null
    }
    const report = vi.fn<AppState['reportVisibleGitHubPRRefreshCandidates']>(async () => {})
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    useAppStore.setState({
      repos: [makeRepo()],
      worktreesByRepo: {
        'repo-1': [makeWorktree({ id: NORMAL, repoId: 'repo-1', path: '/repos/repo-1/main' })]
      },
      rightSidebarOpen: true,
      rightSidebarTab: 'checks',
      reportVisibleGitHubPRRefreshCandidates: report
    })
    render(<Reporter />)
    step(startCreation)
    step(() => startCreation({ phase: 'fetching' }))
    step(cancelCreation)
    expect(report.mock.calls.map((call) => call[0])).toEqual([[NORMAL], [], [NORMAL]])
  })
})
