import { describe, expect, it } from 'vitest'
import {
  setupLayoutOwnerRuntime,
  WORKTREE_ID as WORKTREE_A
} from '../terminal/layout/orca-runtime-layout-owner-start-fixture'
import { readBrowserTabBar } from '../browser/tabs/browser-tab-listing'
import { registerBoundPty, storeOf } from '../terminal/layout/bind-first-pane.test-fixture'

const WORKTREE_B = 'repo-1::/workspace-b'
const TAB_A = '11111111-1111-4111-8111-111111111111'
const LEAF_A = '22222222-2222-4222-8222-222222222222'
const TAB_A2 = '11111111-1111-4111-8111-111111111112'
const LEAF_A2 = '22222222-2222-4222-8222-222222222223'
const TAB_B = '33333333-3333-4333-8333-333333333333'
const LEAF_B = '44444444-4444-4444-8444-444444444444'
const TAB_B2 = '33333333-3333-4333-8333-333333333334'
const LEAF_B2 = '44444444-4444-4444-8444-444444444445'

function setupTwoWorkspaces() {
  const fixture = setupLayoutOwnerRuntime()
  const { runtime } = fixture
  registerBoundPty(runtime, 'pty-a', WORKTREE_A, null, { tabId: TAB_A, leafId: LEAF_A })
  registerBoundPty(runtime, 'pty-a2', WORKTREE_A, null, { tabId: TAB_A2, leafId: LEAF_A2 })
  registerBoundPty(runtime, 'pty-b', WORKTREE_B, null, { tabId: TAB_B, leafId: LEAF_B })
  registerBoundPty(runtime, 'pty-b2', WORKTREE_B, null, { tabId: TAB_B2, leafId: LEAF_B2 })
  const store = storeOf(runtime)!
  const session = store.getWorkspaceSession('local')
  store.parts.sessionSnapshots.setWorkspaceSession(
    {
      ...session,
      tabGroups: {
        ...session.tabGroups,
        [WORKTREE_A]: [
          { id: 'group-a1', worktreeId: WORKTREE_A, activeTabId: TAB_A, tabOrder: [TAB_A] },
          { id: 'group-a2', worktreeId: WORKTREE_A, activeTabId: TAB_A2, tabOrder: [TAB_A2] }
        ],
        [WORKTREE_B]: [
          { id: 'group-b1', worktreeId: WORKTREE_B, activeTabId: TAB_B, tabOrder: [TAB_B] },
          { id: 'group-b2', worktreeId: WORKTREE_B, activeTabId: TAB_B2, tabOrder: [TAB_B2] }
        ]
      }
    },
    'local'
  )
  return fixture
}

function readLeaf(
  runtime: ReturnType<typeof setupLayoutOwnerRuntime>['runtime'],
  tabId: string,
  leafId: string
) {
  return runtime.leafRecord(tabId, leafId)
}

function readFirstPaneSize(
  runtime: ReturnType<typeof setupLayoutOwnerRuntime>['runtime'],
  pane: { workspaceId: string; groupId?: string }
) {
  return runtime.parts.launches['terminalStarts'].mainPaneSplits['starts'].inputs.firstPaneSize(
    pane
  )
}

describe('multi-window graph merge', () => {
  it('keeps overdue runs from launching a second agent before the window restores its terminals', async () => {
    const { runtime } = setupTwoWorkspaces()
    const { publishOrcadRuntimeGraph } =
      await import('../../orcad/host-runtime/orcad-runtime-attachments')
    await publishOrcadRuntimeGraph(runtime, {
      permanentHeadless: false,
      windowRestoresTerminals: true
    })
    expect(runtime.parts.window.canOpenRunTerminals()).toBe(false)
    await runtime.parts.graph.syncWindowGraph(41, { tabs: [], leaves: [] })
    expect(runtime.parts.window.canOpenRunTerminals()).toBe(true)
  })

  it('fences a reloading secondary window and drops only its mounts, views, and grids on close', async () => {
    const { runtime } = setupTwoWorkspaces()
    runtime.parts.graph.attachWindow(1)
    runtime.parts.graph.attachWindow(2)

    await runtime.parts.graph.syncWindowGraph(1, {
      tabs: [],
      leaves: [],
      rendererGeneration: 'gen-1',
      mountedLeaves: [{ tabId: TAB_A, leafId: LEAF_A, paneRuntimeId: 10, paneTitle: 'Shell A' }],
      terminalGroupGridSizes: { 'group-a1': { cols: 120, rows: 40 } },
      viewByWorkspace: { [WORKTREE_A]: { activeGroupId: 'group-a2' } }
    })
    await runtime.parts.graph.syncWindowGraph(2, {
      tabs: [],
      leaves: [],
      rendererGeneration: 'gen-2',
      mountedLeaves: [{ tabId: TAB_B, leafId: LEAF_B, paneRuntimeId: 20, paneTitle: 'Shell B' }],
      terminalGroupGridSizes: { 'group-b1': { cols: 80, rows: 24 } },
      viewByWorkspace: { [WORKTREE_B]: { activeGroupId: 'group-b2' } }
    })

    // Window 2 reloads: global graph stays ready for window 1, while window 2's old generation is fenced.
    const fence = runtime.parts.graph.graphLifecycle.markRendererReloading(2)
    expect(fence).not.toBeNull()
    expect(runtime.parts.host.getStatus().graphStatus).toBe('ready')
    await expect(
      runtime.parts.graph.syncWindowGraph(2, { tabs: [], leaves: [], rendererGeneration: 'gen-2' })
    ).rejects.toThrow('Runtime graph publisher belongs to a superseded renderer generation')

    // New generation from window 2 is admitted.
    await runtime.parts.graph.syncWindowGraph(2, {
      tabs: [],
      leaves: [],
      rendererGeneration: 'gen-2b',
      mountedLeaves: [{ tabId: TAB_B, leafId: LEAF_B, paneRuntimeId: 21, paneTitle: 'Shell B2' }],
      terminalGroupGridSizes: { 'group-b1': { cols: 84, rows: 26 } },
      viewByWorkspace: { [WORKTREE_B]: { activeGroupId: 'group-b2' } }
    })
    expect(readLeaf(runtime, TAB_B, LEAF_B)).toMatchObject({
      paneRuntimeId: 21,
      paneTitle: 'Shell B2'
    })

    // Window 2 closes: leaf B parks and group-b1 drops, while window 1 stays ready and mounted.
    runtime.parts.graph.graphLifecycle.markGraphUnavailable(2)
    expect(runtime.parts.host.getStatus().graphStatus).toBe('ready')
    expect(runtime.parts.host.getStatus().authoritativeWindowId).toBe(1)
    expect(readLeaf(runtime, TAB_A, LEAF_A)?.parked).toBeUndefined()
    expect(readLeaf(runtime, TAB_B, LEAF_B)?.parked).toBe(true)
    expect(readFirstPaneSize(runtime, { workspaceId: WORKTREE_A, groupId: 'group-a1' })).toEqual({
      cols: 120,
      rows: 40
    })
    expect(readFirstPaneSize(runtime, { workspaceId: WORKTREE_B, groupId: 'group-b1' })).toEqual({
      cols: 120,
      rows: 40,
      startGridUnmeasured: true
    })
  })

  it('handles attach-before-detach overlap on the same leaf with active beating parked and no drop on source detach', async () => {
    const { runtime } = setupTwoWorkspaces()
    runtime.parts.graph.attachWindow(1)
    runtime.parts.graph.attachWindow(2)

    await runtime.parts.graph.syncWindowGraph(1, {
      tabs: [],
      leaves: [],
      rendererGeneration: 'gen-1',
      mountedLeaves: [{ tabId: TAB_A, leafId: LEAF_A, paneRuntimeId: 10, paneTitle: 'Source' }]
    })
    // Parked copy in destination does not displace active source.
    await runtime.parts.graph.syncWindowGraph(2, {
      tabs: [],
      leaves: [],
      rendererGeneration: 'gen-2',
      mountedLeaves: [
        { tabId: TAB_A, leafId: LEAF_A, paneRuntimeId: 20, paneTitle: 'Dest Parked', parked: true }
      ]
    })
    expect(readLeaf(runtime, TAB_A, LEAF_A)).toMatchObject({
      paneRuntimeId: 10,
      paneTitle: 'Source'
    })
    expect(readLeaf(runtime, TAB_A, LEAF_A)?.parked).toBeUndefined()

    // Destination mounts active before source detaches: newest active wins with no duplicate leaf.
    await runtime.parts.graph.syncWindowGraph(2, {
      tabs: [],
      leaves: [],
      rendererGeneration: 'gen-2',
      mountedLeaves: [{ tabId: TAB_A, leafId: LEAF_A, paneRuntimeId: 21, paneTitle: 'Dest Active' }]
    })
    expect(readLeaf(runtime, TAB_A, LEAF_A)).toMatchObject({
      paneRuntimeId: 21,
      paneTitle: 'Dest Active'
    })

    // Source detaches: leaf stays live and unparked on destination with no flicker.
    await runtime.parts.graph.syncWindowGraph(1, {
      tabs: [],
      leaves: [],
      rendererGeneration: 'gen-1',
      mountedLeaves: []
    })
    expect(readLeaf(runtime, TAB_A, LEAF_A)).toMatchObject({
      paneRuntimeId: 21,
      paneTitle: 'Dest Active'
    })
    expect(readLeaf(runtime, TAB_A, LEAF_A)?.parked).toBeUndefined()
  })

  it('drops a closed last browser tab whose window never withdraws its view', async () => {
    const { runtime } = setupLayoutOwnerRuntime()
    const { graph, layout, tabs } = runtime.parts
    graph.attachWindow(1)
    await layout.applyLayoutCommand({
      type: 'openBrowserTab',
      workspace: WORKTREE_A,
      tabId: 'tab-1',
      browserTabId: 'browser-1',
      pageId: 'page-1'
    })
    await graph.syncWindowGraph(1, {
      tabs: [],
      leaves: [],
      viewByWorkspace: {
        [WORKTREE_A]: {
          activeGroupId: null,
          browserPageInventory: [
            {
              browserPageId: 'page-1',
              browserWorkspaceId: 'browser-1',
              title: 'Example',
              url: 'https://example.com/',
              profileId: null,
              loadError: null,
              certificateFailure: null
            }
          ]
        }
      }
    })
    const pageIds = () =>
      readBrowserTabBar(tabs.mobileSessionTabsByWorktree, WORKTREE_A, () => true).map(
        (entry) => entry.browserPageId
      )
    expect(pageIds()).toEqual(['page-1'])

    await layout.applyLayoutCommand({
      type: 'closeTabs',
      workspace: WORKTREE_A,
      tabIds: ['tab-1']
    })
    await Promise.resolve()

    expect(pageIds()).toEqual([])
  })
})
