// Clicking or mounting a split whose active pane is still resuming must not bounce focus onto a faster sibling, while a failed or plain unbound pane still falls back.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTerminalPaneManagerOptions } from './terminal-pane-manager-options'
import { createPaneManagerOptionsTestContext } from './terminal-pane-manager-options-test-context'
import { prepareTerminalPaneScrollback } from './terminal-pane-mount-scrollback'

type ActivePaneArg = Parameters<
  NonNullable<ReturnType<typeof createTerminalPaneManagerOptions>['onActivePaneChange']>
>[0]

vi.mock('@/store/index', async () => {
  const { createTestStore } = await import('@/store/testing/app-store-test-fixture')
  return { useAppStore: createTestStore() }
})

const { useAppStore: store } = await import('@/store/index')

const WT = 'repo-1::/work/feature'
const TAB_ID = 'tab-split-1'
const LEAF_A = '00000000-0000-4000-8000-000000000001'
const LEAF_B = '00000000-0000-4000-8000-000000000002'
const SPLIT_ROOT = {
  type: 'split' as const,
  direction: 'vertical' as const,
  ratio: 0.5,
  first: { type: 'leaf' as const, leafId: LEAF_A },
  second: { type: 'leaf' as const, leafId: LEAF_B }
}

function makePane(id: number, leafId: string): ActivePaneArg {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: onActivePaneChange only reads id and leafId from Pane.
  return { id, leafId } as ActivePaneArg
}

function makeContext(setActivePane: ReturnType<typeof vi.fn>) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test passes minimal ptyDeps needed by createTerminalPaneManagerOptions.
  const ptyDeps = {
    tabId: TAB_ID,
    worktreeId: WT,
    paneTransportsRef: { current: new Map() },
    isVisibleRef: { current: true },
    updateTabTitle: vi.fn(),
    startup: null
  } as unknown as Parameters<typeof createPaneManagerOptionsTestContext>[0]
  const context = createPaneManagerOptionsTestContext(ptyDeps, null, '/work/feature')
  context.shouldPersistLayout = () => true
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: onActivePaneChange only uses getNumericIdForLeaf and setActivePane.
  context.deps.managerRef.current = {
    getNumericIdForLeaf: (leafId: string) => (leafId === LEAF_A ? 1 : leafId === LEAF_B ? 2 : null),
    setActivePane
  } as unknown as typeof context.deps.managerRef.current
  return context
}

describe('resuming pane active focus', () => {
  beforeEach(() => {
    store.setState(store.getInitialState(), true)
    store.setState({
      terminalLayoutsByTabId: {
        [TAB_ID]: {
          root: SPLIT_ROOT,
          activeLeafId: LEAF_B,
          expandedLeafId: null,
          ptyIdsByLeafId: { [LEAF_B]: 'pty-b' }
        }
      }
    })
  })

  afterEach(() => {
    vi.clearAllMocks()
  })

  it('does not bounce focus when clicking a pane whose start is sleeping, starting, or resuming, and bounces once it fails or clears', () => {
    const setActivePane = vi.fn()
    const context = makeContext(setActivePane)
    const options = createTerminalPaneManagerOptions(context)
    const paneA = makePane(1, LEAF_A)

    for (const status of ['sleeping', 'starting', 'resuming'] as const) {
      setActivePane.mockClear()
      vi.mocked(context.deps.persistLayoutSnapshot).mockClear()
      store.setState({
        terminalPaneStartsByPaneKey: { [`${TAB_ID}:${LEAF_A}`]: { status } }
      })

      options.onActivePaneChange?.(paneA, 'user')

      expect(setActivePane).not.toHaveBeenCalled()
      expect(context.deps.persistLayoutSnapshot).toHaveBeenCalledTimes(1)
    }

    // Resume failure: clicking the failed pane falls back to the live bound sibling.
    setActivePane.mockClear()
    vi.mocked(context.deps.persistLayoutSnapshot).mockClear()
    store.setState({
      terminalPaneStartsByPaneKey: {
        [`${TAB_ID}:${LEAF_A}`]: { status: 'failed', reason: 'spawn failed' }
      }
    })

    options.onActivePaneChange?.(paneA, 'user')

    expect(setActivePane).toHaveBeenCalledWith(2, { focus: true, interaction: 'user' })
    expect(context.deps.persistLayoutSnapshot).not.toHaveBeenCalled()

    // Cleared status without binding: also falls back to the bound sibling.
    setActivePane.mockClear()
    store.setState({ terminalPaneStartsByPaneKey: {} })

    options.onActivePaneChange?.(paneA, 'user')

    expect(setActivePane).toHaveBeenCalledWith(2, { focus: true, interaction: 'user' })
  })

  it('keeps activeLeafId on a still-resuming pane during mount normalization and falls back when failed', () => {
    const context = makeContext(vi.fn())
    context.deps.initialLayoutRef.current = {
      root: SPLIT_ROOT,
      activeLeafId: LEAF_A,
      expandedLeafId: null,
      ptyIdsByLeafId: { [LEAF_B]: 'pty-b' }
    }
    store.setState({
      terminalPaneStartsByPaneKey: { [`${TAB_ID}:${LEAF_A}`]: { status: 'starting' } }
    })

    prepareTerminalPaneScrollback(context.deps, {}, undefined)

    expect(context.deps.initialLayoutRef.current.activeLeafId).toBe(LEAF_A)

    // If resume failed before mount, mount normalization falls back to the bound sibling.
    store.setState({
      terminalPaneStartsByPaneKey: {
        [`${TAB_ID}:${LEAF_A}`]: { status: 'failed', reason: 'spawn failed' }
      }
    })

    prepareTerminalPaneScrollback(context.deps, {}, undefined)

    expect(context.deps.initialLayoutRef.current.activeLeafId).toBe(LEAF_B)
  })
})
