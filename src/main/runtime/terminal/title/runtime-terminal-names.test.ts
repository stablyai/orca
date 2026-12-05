import { expect, it } from 'vitest'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { setRuntimeDesktopSurface } from '../../construction/runtime-desktop-surface'
import {
  setupLayoutOwnerRuntime,
  WORKTREE_ID
} from '../layout/orca-runtime-layout-owner-start-fixture'
import { registerBoundPty, withBoundPane } from '../layout/bind-first-pane.test-fixture'
import { storeOf } from '../layout/profile-session-store.test-fixture'

it('publishes a rename and reset for a live terminal the open host window holds no pane for', async () => {
  const { runtime, session } = setupLayoutOwnerRuntime()
  setRuntimeDesktopSurface({
    showNotification: () => false,
    hasWindow: () => true,
    hasLiveRenderer: () => true,
    sendToWindow: () => true,
    requestRenderer: () => Promise.reject(new Error('unexpected renderer request'))
  })
  const tabId = '11111111-1111-4111-8111-111111111111'
  const leafId = '22222222-2222-4222-8222-222222222222'
  const handle = 'term_paired_title'
  const ptyId = 'pty-paired-title'
  const rowId = `${tabId}::${leafId}`
  runtime.attachWindow(1)
  registerBoundPty(runtime, ptyId, WORKTREE_ID, null, { tabId, leafId, terminalHandle: handle })
  // Main's tab carries the title the window shows (switch on, main binds the pane).
  const saved = session()
  storeOf(runtime)?.setWorkspaceSession?.({
    ...saved,
    tabsByWorktree: {
      ...saved.tabsByWorktree,
      [WORKTREE_ID]: (saved.tabsByWorktree[WORKTREE_ID] ?? []).map((tab) =>
        tab.id === tabId ? { ...tab, customTitle: 'Original title' } : tab
      )
    }
  })
  try {
    // Switch off the window publishes the rows; switch on main writes them and drops this frame.
    await runtime.syncWindowGraph(1, {
      tabs: [],
      leaves: [],
      mobileSessionTabs: [
        {
          worktree: WORKTREE_ID,
          publicationEpoch: 'paired-title',
          snapshotVersion: 1,
          activeGroupId: null,
          activeTabId: rowId,
          activeTabType: 'terminal',
          tabs: [
            {
              type: 'terminal',
              id: rowId,
              parentTabId: tabId,
              leafId,
              ptyId,
              title: 'Terminal',
              customTitle: 'Original title',
              isActive: true
            }
          ]
        }
      ]
    })
    const published = async () => {
      const result = await runtime.listMobileSessionTabs(`id:${WORKTREE_ID}`)
      const tab = result.tabs.find((entry) => entry.id === rowId)
      return {
        customTitle: tab?.type === 'terminal' ? tab.customTitle : undefined,
        publicationEpoch: result.publicationEpoch
      }
    }

    const before = await published()
    expect(before.customTitle).toBe('Original title')
    await runtime.renameTerminal(handle, ' Paired title ')
    // One publisher for the rows: a rename keeps their epoch, so clients take it as a newer version.
    expect(await published()).toEqual({
      customTitle: 'Paired title',
      publicationEpoch: before.publicationEpoch
    })
    await runtime.renameTerminal(handle, '   ')
    expect((await published()).customTitle).toBeNull()
  } finally {
    await runtime.onPtyExit(ptyId, 0)
    setRuntimeDesktopSurface(null)
  }
})

it.each([
  { tab: {}, processTitle: null, expected: 'workspace' },
  { tab: {}, processTitle: 'vim', expected: 'vim' },
  { tab: { quickCommandLabel: 'Dev server' }, processTitle: 'vim', expected: 'Dev server' },
  { tab: { customTitle: 'Build server' }, processTitle: 'vim', expected: 'Build server' },
  {
    tab: { customTitle: 'Build server' },
    processTitle: 'vim',
    rename: 'Renamed',
    expected: 'Renamed'
  },
  // A PTY reattached without its pane binding keeps its rename on itself, not on the saved tab.
  {
    tab: { customTitle: 'Build server' },
    processTitle: 'vim',
    rename: 'Renamed',
    unbound: true,
    expected: 'Renamed'
  }
])(
  "lists a terminal the window has not shown by its saved tab's name ($expected)",
  async ({ tab: savedTab, processTitle, rename, unbound, expected }) => {
    const { runtime, store, session } = setupLayoutOwnerRuntime()
    Object.assign(store, {
      getWorkspaceSessionHostIds: () => ['local'],
      getWorktreeMeta: () => undefined,
      getAllWorktreeMeta: () => ({})
    })
    const pane = {
      tabId: 'tab-unshown',
      leafId: '33333333-3333-4333-8333-333333333333',
      ptyId: `${WORKTREE_ID}@@unshown`,
      worktreeId: WORKTREE_ID
    }
    const bound = withBoundPane(session(), pane)
    store.setWorkspaceSession({
      ...bound,
      tabsByWorktree: {
        ...bound.tabsByWorktree,
        [WORKTREE_ID]: (bound.tabsByWorktree[WORKTREE_ID] ?? []).map((tab) =>
          tab.id === pane.tabId ? { ...tab, ...savedTab } : tab
        )
      }
    })
    runtime.registerPty(pane.ptyId, WORKTREE_ID, null, unbound ? undefined : pane)
    try {
      if (processTitle) {
        runtime.onPtyData(pane.ptyId, `\x1b]0;${processTitle}\x07`, 1)
      }
      runtime.attachWindow(1)
      // The first graph may predate the spawn (#7587); the second shows the window holds no pane.
      await runtime.syncWindowGraph(1, { tabs: [], leaves: [] })
      await runtime.syncWindowGraph(1, { tabs: [], leaves: [] })

      const listed = async () =>
        (await runtime.listTerminals(`id:${WORKTREE_ID}`)).terminals.find(
          (terminal) => terminal.ptyId === pane.ptyId
        )
      const handle = (await listed())?.handle
      if (rename && handle) {
        await runtime.renameTerminal(handle, rename)
      }
      // With main owning layout, a pane saved in main's layout is not orphaned just because the window has not shown it.
      expect(await listed()).toMatchObject({
        orphaned: !ORCA_LAYOUT_OWNER_IS_MAIN,
        title: expected
      })
    } finally {
      await runtime.onPtyExit(pane.ptyId, 0)
    }
  }
)
