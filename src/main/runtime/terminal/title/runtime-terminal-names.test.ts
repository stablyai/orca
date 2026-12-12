import { expect, it, vi } from 'vitest'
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
      expect(await listed()).toMatchObject({ orphaned: true, title: expected })
    } finally {
      await runtime.onPtyExit(pane.ptyId, 0)
    }
  }
)

it('waits for window confirmation on setPaneTitle and renameTerminal and fails without mutating manualTitle on renderer_unavailable', async () => {
  const { runtime, store } = setupLayoutOwnerRuntime()
  Object.assign(store, {
    getWorkspaceSessionHostIds: () => ['local'],
    getWorktreeMeta: () => undefined,
    getAllWorktreeMeta: () => ({})
  })
  const tabId = '44444444-4444-4444-8444-444444444444'
  const leafId = '55555555-5555-4555-8555-555555555555'
  const ptyId = `${WORKTREE_ID}@@window-ack`

  let resolvePaneTitle!: (result: { applied: boolean; title: string | null }) => void
  let resolveTabRename!: (result: { applied: boolean; title: string | null }) => void
  const setPaneTitle = vi.fn(
    () =>
      new Promise<{ applied: boolean; title: string | null }>((resolve) => {
        resolvePaneTitle = resolve
      })
  )
  const renameTerminal = vi.fn(
    () =>
      new Promise<{ applied: boolean; title: string | null }>((resolve) => {
        resolveTabRename = resolve
      })
  )
  runtime.setNotifier({
    worktreesChanged: vi.fn(),
    reposChanged: vi.fn(),
    activateWorktree: vi.fn(),
    createTerminal: vi.fn(),
    splitTerminal: vi.fn(),
    renameTerminal,
    setPaneTitle,
    focusTerminal: vi.fn(),
    closeTerminal: vi.fn(),
    terminalFitOverrideChanged: vi.fn(),
    terminalDriverChanged: vi.fn()
  })

  setRuntimeDesktopSurface({
    showNotification: () => false,
    hasWindow: () => true,
    hasLiveRenderer: () => true,
    sendToWindow: () => true,
    requestRenderer: () => Promise.reject(new Error('unexpected renderer request'))
  })
  runtime.attachWindow(1)
  runtime.registerPty(ptyId, WORKTREE_ID, null)
  await runtime.syncWindowGraph(1, {
    tabs: [
      {
        tabId,
        worktreeId: WORKTREE_ID,
        title: 'Terminal 1',
        activeLeafId: leafId,
        layout: { type: 'leaf', leafId }
      }
    ],
    leaves: [{ tabId, leafId, ptyId, worktreeId: WORKTREE_ID, paneRuntimeId: 1 }]
  })
  const leafHandle = (await runtime.listTerminals(`id:${WORKTREE_ID}`)).terminals.find(
    (terminal) => terminal.ptyId === ptyId
  )!.handle

  try {
    let paneSettled = false
    const pendingPane = runtime.setPaneTitle(leafHandle, ' Build ').then((result) => {
      paneSettled = true
      return result
    })
    await Promise.resolve()
    expect(paneSettled).toBe(false)
    resolvePaneTitle({ applied: true, title: 'Build' })
    await expect(pendingPane).resolves.toEqual({
      handle: leafHandle,
      tabId,
      leafId,
      title: 'Build'
    })

    setPaneTitle.mockResolvedValueOnce({ applied: false, title: null })
    await expect(runtime.setPaneTitle(leafHandle, 'Dropped')).rejects.toThrow(
      'renderer_unavailable'
    )

    let tabSettled = false
    const pendingRename = runtime.renameTerminal(leafHandle, ' Server ').then((result) => {
      tabSettled = true
      return result
    })
    await Promise.resolve()
    expect(tabSettled).toBe(false)
    resolveTabRename({ applied: true, title: 'Server' })
    await expect(pendingRename).resolves.toEqual({
      handle: leafHandle,
      tabId,
      title: 'Server'
    })

    renameTerminal.mockResolvedValueOnce({ applied: false, title: null })
    await expect(runtime.renameTerminal(leafHandle, 'Dropped')).rejects.toThrow(
      'renderer_unavailable'
    )

    // Unshown PTY with a saved tab: falls back to headless publish when the window does not hold
    // the tab, and rejects without mutating manualTitle when the renderer is unavailable.
    await runtime.syncWindowGraph(1, { tabs: [], leaves: [] })
    await runtime.syncWindowGraph(1, { tabs: [], leaves: [] })
    const ptyHandle = (await runtime.listTerminals(`id:${WORKTREE_ID}`)).terminals.find(
      (terminal) => terminal.ptyId === ptyId
    )!.handle
    renameTerminal.mockResolvedValueOnce({ applied: false, title: null })
    await expect(runtime.renameTerminal(ptyHandle, ' Headless ')).resolves.toEqual({
      handle: ptyHandle,
      tabId,
      title: 'Headless'
    })
    renameTerminal.mockRejectedValueOnce(new Error('renderer_unavailable'))
    await expect(runtime.renameTerminal(ptyHandle, 'Lost')).rejects.toThrow('renderer_unavailable')
    const listed = (await runtime.listTerminals(`id:${WORKTREE_ID}`)).terminals.find(
      (terminal) => terminal.ptyId === ptyId
    )
    expect(listed?.title).toBe('Headless')
  } finally {
    await runtime.onPtyExit(ptyId, 0)
    setRuntimeDesktopSurface(null)
  }
})
