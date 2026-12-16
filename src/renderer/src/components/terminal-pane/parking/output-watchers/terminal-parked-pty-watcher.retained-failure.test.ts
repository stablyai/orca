import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ParkedTabWatcherEntry } from './terminal-parked-watcher-registry'

const mocks = vi.hoisted(() => {
  const exitHandlers = new Map<string, (code: number, context: { hadPrimary: boolean }) => void>()
  const storeState = {
    tabsByWorktree: {},
    terminalLayoutsByTabId: {},
    runtimePaneTitlesByTabId: {},
    suppressedPtyExitIds: {},
    isPtyShutdownPending: () => false,
    markUnverifiedPtyLoss: vi.fn(),
    clearRuntimePaneTitle: vi.fn(),
    setTabLayout: vi.fn(),
    updateTabTitle: vi.fn(),
    clearTabLaunchAgent: vi.fn()
  }
  return {
    exitHandlers,
    storeState,
    closeTerminalTab: vi.fn(),
    startParkedTerminalByteWatcher: vi.fn(() => vi.fn())
  }
})

vi.mock('@/store/index', () => ({
  useAppStore: { getState: () => mocks.storeState }
}))
vi.mock('@/lib/workspace/ownership/resolve-owner', () => ({
  runtimeEnvironmentIdUnlessTwin: () => null
}))
vi.mock('./parked-terminal-byte-watcher', () => ({
  startParkedTerminalByteWatcher: mocks.startParkedTerminalByteWatcher
}))
vi.mock('../../pty-transport/delivery/pty-dispatcher', () => ({
  subscribeToPtyExit: (
    ptyId: string,
    handler: (code: number, context: { hadPrimary: boolean }) => void
  ) => {
    mocks.exitHandlers.set(ptyId, handler)
    return () => mocks.exitHandlers.delete(ptyId)
  }
}))
vi.mock('../../../terminal/tab-lifecycle/terminal-tab-actions', () => ({
  closeTerminalTab: mocks.closeTerminalTab
}))
vi.mock('../../../terminal/provider-snapshots/terminal-provider-gone-sessions', () => ({
  terminalProviderSessionIsGone: () => false
}))

import { startParkedPtyWatcher } from './terminal-parked-pty-watcher'

const WORKTREE = 'wt-1'
const TAB = 'tab-1'
const LEAF_A = '11111111-1111-4111-8111-111111111111'
const LEAF_B = '22222222-2222-4222-8222-222222222222'
const PTY_A = 'wt-1@@pty-a'
const PTY_B = 'wt-1@@pty-b'

function startWatcher(ptyId: string, leafId: string, paneId: number, entry: ParkedTabWatcherEntry) {
  startParkedPtyWatcher({
    worktreeId: WORKTREE,
    tab: { id: TAB, ptyId: PTY_A },
    pane: { ptyId, paneId, leafId, drivesTabTitle: false },
    entry,
    restoreTitleOnRegister: false,
    restorePolicy: {}
  })
}

describe('parked failed pane retention', () => {
  beforeEach(() => {
    mocks.exitHandlers.clear()
    mocks.closeTerminalTab.mockClear()
    mocks.startParkedTerminalByteWatcher.mockClear()
    mocks.storeState.tabsByWorktree = {
      [WORKTREE]: [{ id: TAB, worktreeId: WORKTREE, ptyId: PTY_A }]
    }
    mocks.storeState.terminalLayoutsByTabId = {
      [TAB]: {
        root: {
          type: 'split',
          direction: 'vertical',
          first: { type: 'leaf', leafId: LEAF_A },
          second: { type: 'leaf', leafId: LEAF_B }
        },
        activeLeafId: LEAF_A,
        ptyIdsByLeafId: { [LEAF_A]: PTY_A, [LEAF_B]: PTY_B }
      }
    }
    mocks.storeState.suppressedPtyExitIds = {}
    mocks.storeState.setTabLayout.mockClear()
    mocks.storeState.setTabLayout.mockImplementation((tabId: string, layout: unknown) => {
      mocks.storeState.terminalLayoutsByTabId[tabId] = layout
    })
  })

  it('keeps a failed pane in a parked split tab instead of collapsing its leaf', () => {
    const entry: ParkedTabWatcherEntry = {
      worktreeId: WORKTREE,
      tabPtyId: PTY_A,
      paneIdByPtyId: new Map(),
      disposersByPtyId: new Map()
    }
    startWatcher(PTY_A, LEAF_A, 1, entry)
    startWatcher(PTY_B, LEAF_B, 2, entry)
    expect(entry.disposersByPtyId.size).toBe(2)

    const exit = mocks.exitHandlers.get(PTY_A)
    expect(exit).toBeTypeOf('function')
    exit!(1, { hadPrimary: false })

    expect(entry.disposersByPtyId.has(PTY_A)).toBe(false)
    expect(entry.disposersByPtyId.has(PTY_B)).toBe(true)
    expect(mocks.storeState.terminalLayoutsByTabId[TAB].ptyIdsByLeafId).toEqual({
      [LEAF_A]: PTY_A,
      [LEAF_B]: PTY_B
    })
    expect(mocks.closeTerminalTab).not.toHaveBeenCalled()
  })
})
