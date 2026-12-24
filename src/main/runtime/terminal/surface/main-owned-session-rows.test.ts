import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { LAYOUT_CACHE_ORACLE_ENV } from '../../../../shared/workspace-layout/layout-cache-oracle-diff'
import {
  setupLayoutOwnerRuntime,
  WORKTREE_ID
} from '../layout/orca-runtime-layout-owner-start-fixture'
import {
  bindPaneFirst,
  closeTabFirst,
  registerBoundPty
} from '../layout/bind-first-pane.test-fixture'
import { getRuntimeBrowserPageRegistry } from '../../browser/client-pages/runtime-browser-page-registry'
import {
  getRuntimeDesktopSurface,
  setRuntimeDesktopSurface
} from '../../construction/runtime-desktop-surface'
import { HEADLESS_RUNTIME_WINDOW_ID } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'

beforeEach(() => {
  vi.stubEnv(LAYOUT_CACHE_ORACLE_ENV, '1')
})
afterEach(() => {
  setRuntimeDesktopSurface(null)
  vi.unstubAllEnvs()
})

const TAB_A = '11111111-1111-4111-8111-111111111111'
const TAB_B = '33333333-3333-4333-8333-333333333333'

// Main writes these rows only on the layout-owner path; the window writes them otherwise.
it("keeps a window's reported recent tabs through the held-row write, and a resend changes nothing", async () => {
  const { runtime } = setupLayoutOwnerRuntime()
  runtime.attachWindow(1)
  registerBoundPty(runtime, 'pty-a', WORKTREE_ID, null, {
    tabId: TAB_A,
    leafId: '22222222-2222-4222-8222-222222222222'
  })
  registerBoundPty(runtime, 'pty-b', WORKTREE_ID, null, {
    tabId: TAB_B,
    leafId: '44444444-4444-4444-8444-444444444444'
  })
  const graph = { tabs: [], leaves: [], mobileSessionTabs: [], rendererGeneration: 'gen-1' }
  await runtime.syncWindowGraph(1, graph)
  const listed = () => runtime.listMobileSessionTabs(`id:${WORKTREE_ID}`)
  const group = (await listed()).tabGroups?.[0]
  expect(group?.tabOrder).toEqual([TAB_A, TAB_B])
  const view = {
    [WORKTREE_ID]: {
      activeGroupId: group!.id,
      activeTabByGroup: { [group!.id]: TAB_A },
      recentTabsByGroup: { [group!.id]: [TAB_B, TAB_A] }
    }
  }

  await runtime.syncWindowGraph(1, { ...graph, viewByWorkspace: view })
  const reported = await listed()
  expect(reported.tabGroups?.[0]).toMatchObject({
    activeTabId: TAB_A,
    recentTabIds: [TAB_B, TAB_A]
  })

  await runtime.syncWindowGraph(1, { ...graph, viewByWorkspace: view })
  const resent = await listed()
  expect(resent.snapshotVersion).toBe(reported.snapshotVersion)
  expect(resent.publicationEpoch).toBe('gen-1')
})

it('writes a windowless host under a headless epoch, which headless tab activation reads', async () => {
  const { runtime } = setupLayoutOwnerRuntime()
  registerBoundPty(runtime, 'pty-a', WORKTREE_ID, null, {
    tabId: TAB_A,
    leafId: '22222222-2222-4222-8222-222222222222'
  })
  await runtime.syncWindowGraph(HEADLESS_RUNTIME_WINDOW_ID, { tabs: [], leaves: [] })
  const listed = await runtime.listMobileSessionTabs(`id:${WORKTREE_ID}`)
  expect(listed.tabs.map((row) => row.id)).toContain(
    `${TAB_A}::22222222-2222-4222-8222-222222222222`
  )
  expect(listed.publicationEpoch).toMatch(/^headless:/)
})

it('shows a client-hosted page in a workspace whose layout lists no row and holds none', async () => {
  const { runtime } = setupLayoutOwnerRuntime()
  const tab = { worktreeId: WORKTREE_ID, tabId: TAB_A }
  bindPaneFirst(runtime, {
    ...tab,
    leafId: '22222222-2222-4222-8222-222222222222',
    ptyId: 'pty-a'
  })
  closeTabFirst(runtime, tab)
  await runtime.syncWindowGraph(HEADLESS_RUNTIME_WINDOW_ID, { tabs: [], leaves: [] })
  expect(runtime.writesMainRowsOf(WORKTREE_ID)).toBe(true)
  getRuntimeBrowserPageRegistry(runtime).publishClientPage({
    browserPageId: 'page-1',
    workspaceId: WORKTREE_ID,
    browserProfileId: 'default',
    executionHostKey: 'local',
    placement: {
      kind: 'client',
      browserHostClientId: 'desktop-2',
      browserHostGeneration: 1,
      pageHostGeneration: 1
    },
    url: 'https://example.com',
    loading: false,
    active: true
  })
  const listed = await runtime.listMobileSessionTabs(`id:${WORKTREE_ID}`)
  expect(listed.tabs).toEqual([
    expect.objectContaining({
      type: 'browser',
      browserPageId: 'page-1',
      url: 'https://example.com'
    })
  ])
})

it('lists a client-hosted page until it retires on a serve host whose window is open', async () => {
  const { runtime } = setupLayoutOwnerRuntime()
  setRuntimeDesktopSurface({ ...getRuntimeDesktopSurface(), hasWindow: () => true })
  // Only serve has the offscreen backend, and it keeps it once its desktop window opens.
  runtime.setOffscreenBrowserBackend({
    createTab: async () => ({ browserPageId: 'unused' }),
    closeTab: async () => {},
    setTabProfile: async () => {},
    ownsTab: () => false
  })
  runtime.attachWindow(1)
  registerBoundPty(runtime, 'pty-a', WORKTREE_ID, null, {
    tabId: TAB_A,
    leafId: '22222222-2222-4222-8222-222222222222'
  })
  await runtime.syncWindowGraph(1, { tabs: [], leaves: [], rendererGeneration: 'gen-1' })
  const placement = {
    kind: 'client' as const,
    browserHostClientId: 'desktop-2',
    browserHostGeneration: 1,
    pageHostGeneration: 1
  }
  const pages = getRuntimeBrowserPageRegistry(runtime)
  pages.publishClientPage({
    browserPageId: 'page-1',
    workspaceId: WORKTREE_ID,
    browserProfileId: 'default',
    executionHostKey: 'local',
    placement,
    url: 'about:blank',
    loading: false,
    active: true
  })
  const listedTypes = async () =>
    (await runtime.listMobileSessionTabs(`id:${WORKTREE_ID}`)).tabs.map((row) => row.type)
  expect(await listedTypes()).toEqual(['terminal', 'browser'])
  // A read that changes nothing stores nothing, though the page is active and the terminal is shown.
  const { snapshotVersion } = await runtime.listMobileSessionTabs(`id:${WORKTREE_ID}`)
  const reread = await runtime.listMobileSessionTabs(`id:${WORKTREE_ID}`)
  expect(reread.snapshotVersion).toBe(snapshotVersion)

  pages.retirePage('page-1', placement)
  expect(await listedTypes()).toEqual(['terminal'])
})

it('restamps unchanged rows under a headless epoch when the host window closes', async () => {
  const { runtime } = setupLayoutOwnerRuntime()
  runtime.attachWindow(1)
  registerBoundPty(runtime, 'pty-a', WORKTREE_ID, null, {
    tabId: TAB_A,
    leafId: '22222222-2222-4222-8222-222222222222'
  })
  await runtime.syncWindowGraph(1, { tabs: [], leaves: [], rendererGeneration: 'gen-1' })
  const listed = () => runtime.listMobileSessionTabs(`id:${WORKTREE_ID}`)
  const before = await listed()
  expect(before.publicationEpoch).toBe('gen-1')
  runtime.closeHostWindow()
  const after = await listed()
  expect(after.publicationEpoch).toMatch(/^headless:/)
  expect(after.tabs.map((row) => row.id)).toEqual(before.tabs.map((row) => row.id))
})

it('clears held rows of a removed workspace even when another workspace replaces it in the same flush', async () => {
  const WORKTREE_B = 'repo-1::/workspace-b'
  const { runtime, store, session } = setupLayoutOwnerRuntime()
  registerBoundPty(runtime, 'pty-a', WORKTREE_ID, null, {
    tabId: TAB_A,
    leafId: '22222222-2222-4222-8222-222222222222'
  })
  await runtime.syncWindowGraph(HEADLESS_RUNTIME_WINDOW_ID, { tabs: [], leaves: [] })
  const before = await runtime.listMobileSessionTabs(`id:${WORKTREE_ID}`)
  expect(before.tabs.map((row) => row.id)).toContain(
    `${TAB_A}::22222222-2222-4222-8222-222222222222`
  )

  // Remove WORKTREE_ID and open WORKTREE_B in one session update: owned count stays 1,
  // so rowsFrom.size (1) is not > surfaces.worktreeIds.size (1).
  const current = session()
  const { [WORKTREE_ID]: _removedTabs, ...restTabs } = current.tabsByWorktree
  const { [TAB_A]: _removedLayout, ...restLayouts } = current.terminalLayoutsByTabId
  store.setWorkspaceSession({
    ...current,
    tabsByWorktree: {
      ...restTabs,
      [WORKTREE_B]: [
        {
          id: TAB_B,
          ptyId: 'pty-b',
          worktreeId: WORKTREE_B,
          title: 'Terminal',
          customTitle: null,
          color: null,
          sortOrder: 0,
          createdAt: 2
        }
      ]
    },
    terminalLayoutsByTabId: {
      ...restLayouts,
      [TAB_B]: {
        activeLeafId: '44444444-4444-4444-8444-444444444444',
        expandedLeafId: null,
        root: { type: 'leaf', leafId: '44444444-4444-4444-8444-444444444444' },
        ptyIdsByLeafId: { '44444444-4444-4444-8444-444444444444': 'pty-b' }
      }
    }
  })
  await Promise.resolve()
  await Promise.resolve()

  const afterA = await runtime.listMobileSessionTabs(`id:${WORKTREE_ID}`)
  expect(afterA.tabs).toEqual([])
  const afterB = await runtime.listMobileSessionTabs(`id:${WORKTREE_B}`)
  expect(afterB.tabs.map((row) => row.id)).toContain(
    `${TAB_B}::44444444-4444-4444-8444-444444444444`
  )
})
