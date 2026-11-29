// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import type { Bot } from '../../../../shared/bot-types'
import { TooltipProvider } from '@/components/ui/tooltip'

// The panel bodies are lazy and own their data; this test is about the gate, tabs, toggle and memory.
vi.mock('./right-sidebar-panel-content', () => ({
  RightSidebarPanelContent: ({ effectiveTab }: { effectiveTab: string }) => (
    <div data-testid="panel" data-tab={effectiveTab} />
  )
}))

const bots = vi.hoisted(() => new Map<string, unknown>())
vi.mock('@/components/bots/bot-workspace', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/bots/bot-workspace')>()),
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
import { noteOrchestrationSessionWorkersChanged } from '@/lib/orchestration-session-workers'

const NORMAL = 'repo-1::/repos/repo-1/main'
const NEW = 'repo-1::/repos/repo-1/new'
const BOT_HOME = 'folder:bot-home'
const OTHER_BOT_HOME = 'folder:other-bot-home'
const CLOSED_KEY = 'orca.bots.panelClosed'
const BOT_TABS = ['bot-activity', 'bot-connectors', 'bot-chats']
const GENERIC_TABS = ['explorer', 'vault', 'source-control', 'checks']

function bot(id: string, home: string): Bot {
  return {
    id,
    name: id,
    hostId: 'local',
    folderWorkspaceId: home.slice('folder:'.length),
    chatSessionId: null
  } as unknown as Bot
}

function pending(patch: Record<string, unknown> = {}): AppState['pendingWorktreeCreations'] {
  return {
    c1: { creationId: 'c1', status: 'creating', loaderVisible: true, ...patch }
  } as unknown as AppState['pendingWorktreeCreations']
}

const startCreation = (patch?: Record<string, unknown>): void =>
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
const visit = (worktreeId: string): void => useAppStore.setState({ activeWorktreeId: worktreeId })

function Shell(): React.JSX.Element {
  return (
    <TooltipProvider>
      <div data-testid="toggle">
        <RightSidebarToggle />
      </div>
      <RightSidebar />
    </TooltipProvider>
  )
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

/** Committed state after the update's microtasks, before any macrotask: an ordering proxy for first paint. */
async function afterMicrotasks(update: () => void): Promise<void> {
  const flag = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  const previous = flag.IS_REACT_ACT_ENVIRONMENT
  flag.IS_REACT_ACT_ENVIRONMENT = false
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
    flag.IS_REACT_ACT_ENVIRONMENT = previous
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
      useAppStore.getState().toggleRightSidebar() // bot open -> closed, the owner's own choice
    })
    expect(view(container).open).toBe(false)
    expect(closedWrites()).toBe(0)
    step(cancelCreation)
    expect(view(container).open).toBe(true)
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
    step(() => useAppStore.getState().setRightSidebarTab('bot-chats'))
    expect(view(container).panelTab).toBe('bot-chats')
    step(startCreation)
    step(() => useAppStore.getState().toggleRightSidebar())
    step(() => useAppStore.getState().showRightSidebarFiles())
    step(cancelCreation)
    expect(view(container)).toMatchObject({ open: true, placeholder: false, panelTab: 'bot-chats' })

    // No click after cancel: the bot's tab memory is unchanged across a visit away and back.
    step(() => visit(NORMAL))
    step(() => visit(BOT_HOME))
    expect(view(container)).toMatchObject({ open: true, panelTab: 'bot-chats' })

    // A Files click after cancel opens the bot's own files and is remembered as usual.
    const files = container.querySelector<HTMLElement>('[data-activity-item-id="explorer"]')
    expect(files).not.toBeNull()
    step(() => {
      fireEvent.click(files as HTMLElement)
    })
    expect(view(container).panelTab).toBe('explorer')
    expect(useAppStore.getState().activeWorktreeId).toBe(BOT_HOME)
    step(() => visit(NORMAL))
    step(() => visit(BOT_HOME))
    expect(view(container).panelTab).toBe('explorer')
  })

  it('returns to the bot remembered tab after retry then cancel, and after error then back', () => {
    const container = renderOnBotPage()
    step(() => useAppStore.getState().setRightSidebarTab('bot-chats'))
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

  it('shows a Search pick made during creation on the ordinary workspace after cancel', () => {
    const { container } = render(<Shell />)
    step(() => useAppStore.getState().toggleRightSidebar())
    step(startCreation)
    step(() => useAppStore.getState().showRightSidebarSearch())
    expect(view(container).placeholder).toBe(true)
    step(cancelCreation)
    const s = useAppStore.getState()
    expect(view(container)).toMatchObject({ placeholder: false, panelTab: 'explorer' })
    expect(s.activeWorktreeId).toBe(NORMAL)
    expect(s.rightSidebarExplorerView).toBe('search')
    expect(s.rightSidebarExplorerViewByWorktree[NORMAL]).toBeUndefined()
  })

  it('keeps instant folder creation, which shows no creation surface, on the active workspace', () => {
    const container = renderOnBotPage()
    step(() => startCreation({ loaderVisible: false }))
    expect(view(container)).toMatchObject({ open: true, panelTab: 'bot-activity' })
  })

  it('drops the prior chat Activity tab and its worker reads while creating', async () => {
    useAppStore.setState({
      groupsByWorktree: { [NORMAL]: [{ id: 'g1', activeTabId: 'tab-1' }] },
      activeGroupIdByWorktree: { [NORMAL]: 'g1' },
      unifiedTabsByWorktree: {
        [NORMAL]: [
          {
            id: 'tab-1',
            worktreeId: NORMAL,
            entityId: 'session-ordinary',
            contentType: 'agent-session',
            agentSessionAgent: 'claude',
            label: 'Chat'
          }
        ]
      }
    } as never)
    rpc.mockResolvedValue({
      workers: [{ dispatchId: 'd1', title: 'Worker', state: 'done', liveness: 'exited' }],
      workerNotices: true
    })
    const { container } = render(<Shell />)
    step(() => useAppStore.getState().toggleRightSidebar())
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(view(container).tabs).toContain('bot-activity')

    step(startCreation)
    expect(view(container).tabs).toEqual(GENERIC_TABS)
    rpc.mockClear()
    noteOrchestrationSessionWorkersChanged(null, 'session-ordinary')
    await act(async () => {
      await Promise.resolve()
    })
    expect(rpc).not.toHaveBeenCalled()

    step(cancelCreation)
    expect(view(container).tabs).toContain('bot-activity')
  })
})
