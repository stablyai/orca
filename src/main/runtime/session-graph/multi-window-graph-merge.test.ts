import { describe, expect, it } from 'vitest'
import {
  setupLayoutOwnerRuntime,
  WORKTREE_ID as WORKTREE_A
} from '../terminal/layout/orca-runtime-layout-owner-start-fixture'
import { registerBoundPty } from '../terminal/layout/bind-first-pane.test-fixture'
import { storeOf } from '../terminal/layout/profile-session-store.test-fixture'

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
  const session = store.getWorkspaceSession!('local')!
  store.setWorkspaceSession!(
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
  return runtime['firstPaneSize'](pane)
}

describe('multi-window graph merge (M1)', () => {
  it('merges mounted leaves, grid sizes, and active groups per window into one graph for phones and clients', async () => {
    const { runtime } = setupTwoWorkspaces()
    runtime.attachWindow(1)
    runtime.attachWindow(2)

    await runtime.syncWindowGraph(1, {
      tabs: [],
      leaves: [],
      rendererGeneration: 'gen-1',
      mountedLeaves: [{ tabId: TAB_A, leafId: LEAF_A, paneRuntimeId: 10, paneTitle: 'Shell A' }],
      terminalGroupGridSizes: { 'group-a1': { cols: 120, rows: 40 } },
      singleGroupWorkspaceGridSize: { cols: 120, rows: 40 },
      viewByWorkspace: {
        [WORKTREE_A]: { activeGroupId: 'group-a2', activeTabByGroup: { 'group-a1': TAB_A } }
      }
    })

    const beforeLeafA = readLeaf(runtime, TAB_A, LEAF_A)
    expect(beforeLeafA).toMatchObject({ paneRuntimeId: 10, paneTitle: 'Shell A' })
    expect(beforeLeafA?.parked).toBeUndefined()
    // Before window 2 mounts leaf B, leaf B is parked.
    expect(readLeaf(runtime, TAB_B, LEAF_B)?.parked).toBe(true)

    const phoneABefore = await runtime.listMobileSessionTabs(`id:${WORKTREE_A}`)
    expect(phoneABefore.activeGroupId).toBe('group-a2')
    expect(phoneABefore.publicationEpoch).toBe('gen-1')

    await runtime.syncWindowGraph(2, {
      tabs: [],
      leaves: [],
      rendererGeneration: 'gen-2',
      mountedLeaves: [{ tabId: TAB_B, leafId: LEAF_B, paneRuntimeId: 20, paneTitle: 'Shell B' }],
      terminalGroupGridSizes: { 'group-b1': { cols: 88, rows: 28 } },
      singleGroupWorkspaceGridSize: { cols: 88, rows: 28 },
      viewByWorkspace: {
        [WORKTREE_B]: { activeGroupId: 'group-b2', activeTabByGroup: { 'group-b1': TAB_B } }
      }
    })

    // Both windows' mounted leaves are live and unparked simultaneously; unchanged leaf A keeps its record identity.
    const afterLeafA = readLeaf(runtime, TAB_A, LEAF_A)
    const afterLeafB = readLeaf(runtime, TAB_B, LEAF_B)
    expect(afterLeafA).toBe(beforeLeafA)
    expect(afterLeafB).toMatchObject({ paneRuntimeId: 20, paneTitle: 'Shell B' })
    expect(afterLeafB?.parked).toBeUndefined()

    // Grid sizes merge per group and single-group fallback resolves per workspace's reporting window.
    expect(readFirstPaneSize(runtime, { workspaceId: WORKTREE_A, groupId: 'group-a1' })).toEqual({
      cols: 120,
      rows: 40
    })
    expect(readFirstPaneSize(runtime, { workspaceId: WORKTREE_B, groupId: 'group-b1' })).toEqual({
      cols: 88,
      rows: 28
    })
    expect(readFirstPaneSize(runtime, { workspaceId: 'repo-1::/unmeasured-a' })).toEqual({
      cols: 120,
      rows: 40
    })

    // Phones see one merged graph with a stable epoch (gen-1) and no churn on untouched workspace A.
    const phoneAAfter = await runtime.listMobileSessionTabs(`id:${WORKTREE_A}`)
    const phoneB = await runtime.listMobileSessionTabs(`id:${WORKTREE_B}`)
    expect(phoneAAfter.snapshotVersion).toBe(phoneABefore.snapshotVersion)
    expect(phoneAAfter.activeGroupId).toBe('group-a2')
    expect(phoneAAfter.publicationEpoch).toBe('gen-1')
    expect(phoneB.activeGroupId).toBe('group-b2')
    expect(phoneB.publicationEpoch).toBe('gen-1')

    // Unattached windows are still rejected.
    await expect(
      runtime.syncWindowGraph(99, { tabs: [], leaves: [], rendererGeneration: 'gen-99' })
    ).rejects.toThrow('Runtime graph publisher does not match the authoritative window')
  })

  it('keeps concurrent window syncs and secondary status streams from superseding each other', async () => {
    const { runtime } = setupTwoWorkspaces()
    runtime.attachWindow(1)
    runtime.attachWindow(2)

    const [res1, res2] = await Promise.all([
      runtime.syncWindowGraph(1, {
        tabs: [],
        leaves: [],
        rendererGeneration: 'gen-1',
        mountedLeaves: [{ tabId: TAB_A, leafId: LEAF_A, paneRuntimeId: 10 }]
      }),
      runtime.syncWindowGraph(2, {
        tabs: [],
        leaves: [],
        rendererGeneration: 'gen-2',
        mountedLeaves: [{ tabId: TAB_B, leafId: LEAF_B, paneRuntimeId: 20 }]
      })
    ])
    expect(res1.graphStatus).toBe('ready')
    expect(res2.graphStatus).toBe('ready')

    // Secondary window's status stream is accepted for its own generation without resetting primary's.
    expect(
      runtime.syncRendererAgentStatus(2, { type: 'snapshot', epoch: 'gen-2', seq: 1, rows: [] })
    ).toEqual({ accepted: true })
    expect(
      runtime.syncRendererAgentStatus(2, { type: 'snapshot', epoch: 'stale-gen', seq: 2, rows: [] })
    ).toEqual({ accepted: false, reason: 'superseded' })
    expect(
      runtime.syncRendererAgentStatus(1, { type: 'snapshot', epoch: 'gen-1', seq: 1, rows: [] })
    ).toEqual({ accepted: true })
  })

  it('fences a reloading secondary window and drops only its mounts, views, and grids on close', async () => {
    const { runtime } = setupTwoWorkspaces()
    runtime.attachWindow(1)
    runtime.attachWindow(2)

    await runtime.syncWindowGraph(1, {
      tabs: [],
      leaves: [],
      rendererGeneration: 'gen-1',
      mountedLeaves: [{ tabId: TAB_A, leafId: LEAF_A, paneRuntimeId: 10, paneTitle: 'Shell A' }],
      terminalGroupGridSizes: { 'group-a1': { cols: 120, rows: 40 } },
      viewByWorkspace: { [WORKTREE_A]: { activeGroupId: 'group-a2' } }
    })
    await runtime.syncWindowGraph(2, {
      tabs: [],
      leaves: [],
      rendererGeneration: 'gen-2',
      mountedLeaves: [{ tabId: TAB_B, leafId: LEAF_B, paneRuntimeId: 20, paneTitle: 'Shell B' }],
      terminalGroupGridSizes: { 'group-b1': { cols: 80, rows: 24 } },
      viewByWorkspace: { [WORKTREE_B]: { activeGroupId: 'group-b2' } }
    })

    // Window 2 reloads: global graph stays ready for window 1, while window 2's old generation is fenced.
    const fence = runtime.markRendererReloading(2)
    expect(fence).not.toBeNull()
    expect(runtime.getStatus().graphStatus).toBe('ready')
    await expect(
      runtime.syncWindowGraph(2, { tabs: [], leaves: [], rendererGeneration: 'gen-2' })
    ).rejects.toThrow('Runtime graph publisher belongs to a superseded renderer generation')

    // New generation from window 2 is admitted.
    await runtime.syncWindowGraph(2, {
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
    runtime.markGraphUnavailable(2)
    expect(runtime.getStatus().graphStatus).toBe('ready')
    expect(runtime.getStatus().authoritativeWindowId).toBe(1)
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

  it('promotes a remaining window when the authoritative window closes, then falls back to headless when all close', async () => {
    const { runtime } = setupTwoWorkspaces()
    runtime.attachWindow(1)
    runtime.attachWindow(2)

    await runtime.syncWindowGraph(1, {
      tabs: [],
      leaves: [],
      rendererGeneration: 'gen-1',
      mountedLeaves: [{ tabId: TAB_A, leafId: LEAF_A, paneRuntimeId: 10 }]
    })
    await runtime.syncWindowGraph(2, {
      tabs: [],
      leaves: [],
      rendererGeneration: 'gen-2',
      mountedLeaves: [{ tabId: TAB_B, leafId: LEAF_B, paneRuntimeId: 20 }],
      viewByWorkspace: { [WORKTREE_B]: { activeGroupId: 'group-b2' } }
    })

    // Main window closes while window 2 is still open: window 2 becomes authoritative.
    runtime.markGraphUnavailable(1)
    expect(runtime.getStatus()).toMatchObject({
      graphStatus: 'ready',
      authoritativeWindowId: 2
    })
    expect(readLeaf(runtime, TAB_A, LEAF_A)?.parked).toBe(true)
    expect(readLeaf(runtime, TAB_B, LEAF_B)?.parked).toBeUndefined()
    const phoneB = await runtime.listMobileSessionTabs(`id:${WORKTREE_B}`)
    expect(phoneB.publicationEpoch).toBe('gen-2')
    expect(phoneB.activeGroupId).toBe('group-b2')

    // Last window closes: transitions cleanly to headless fallback with both leaves parked.
    runtime.markGraphUnavailable(2)
    expect(runtime.getStatus()).toMatchObject({
      graphStatus: 'ready',
      authoritativeWindowId: 0
    })
    expect(readLeaf(runtime, TAB_B, LEAF_B)?.parked).toBe(true)
    const headlessPhoneB = await runtime.listMobileSessionTabs(`id:${WORKTREE_B}`)
    expect(headlessPhoneB.publicationEpoch).toMatch(/^headless:/)
  })

  it('handles attach-before-detach overlap on the same leaf with active beating parked and no drop on source detach', async () => {
    const { runtime } = setupTwoWorkspaces()
    runtime.attachWindow(1)
    runtime.attachWindow(2)

    await runtime.syncWindowGraph(1, {
      tabs: [],
      leaves: [],
      rendererGeneration: 'gen-1',
      mountedLeaves: [{ tabId: TAB_A, leafId: LEAF_A, paneRuntimeId: 10, paneTitle: 'Source' }]
    })
    // Parked copy in destination does not displace active source.
    await runtime.syncWindowGraph(2, {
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
    await runtime.syncWindowGraph(2, {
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
    await runtime.syncWindowGraph(1, {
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

  it('notifies remote clients to refetch projects after the authoritative renderer graph reloads', async () => {
    const { runtime } = setupTwoWorkspaces()
    runtime.attachWindow(1)

    await runtime.syncWindowGraph(1, {
      tabs: [],
      leaves: [],
      rendererGeneration: 'gen-1',
      mountedLeaves: [{ tabId: TAB_A, leafId: LEAF_A, paneRuntimeId: 10, paneTitle: 'Shell A' }]
    })

    const events: unknown[] = []
    runtime.onClientEvent((event) => {
      if (event.type === 'reposChanged') {
        events.push(event)
      }
    })

    expect(runtime.markRendererReloading(1)).not.toBeNull()
    expect(runtime.getStatus().graphStatus).toBe('reloading')

    await runtime.syncWindowGraph(1, {
      tabs: [],
      leaves: [],
      rendererGeneration: 'gen-1b',
      mountedLeaves: [{ tabId: TAB_A, leafId: LEAF_A, paneRuntimeId: 11, paneTitle: 'Shell A' }]
    })
    expect(events).toEqual([{ type: 'reposChanged' }])

    // Only the first reload rebuild republishes.
    await runtime.syncWindowGraph(1, {
      tabs: [],
      leaves: [],
      rendererGeneration: 'gen-1b',
      mountedLeaves: [{ tabId: TAB_A, leafId: LEAF_A, paneRuntimeId: 11, paneTitle: 'Shell A' }]
    })
    expect(events).toEqual([{ type: 'reposChanged' }])
  })

  it('notifies remote clients on the next graph sync after an authoritative reload cancel', async () => {
    const { runtime } = setupTwoWorkspaces()
    runtime.attachWindow(1)

    await runtime.syncWindowGraph(1, {
      tabs: [],
      leaves: [],
      rendererGeneration: 'gen-1',
      mountedLeaves: [{ tabId: TAB_A, leafId: LEAF_A, paneRuntimeId: 10, paneTitle: 'Shell A' }]
    })

    const events: unknown[] = []
    runtime.onClientEvent((event) => {
      if (event.type === 'reposChanged') {
        events.push(event)
      }
    })

    const fence = runtime.markRendererReloading(1)
    expect(fence).not.toBeNull()
    expect(runtime.markRendererReloadCancelled(1, fence!)).toBe(true)
    expect(runtime.getStatus().graphStatus).toBe('ready')
    expect(events).toEqual([])

    await runtime.syncWindowGraph(1, {
      tabs: [],
      leaves: [],
      rendererGeneration: 'gen-1',
      mountedLeaves: [{ tabId: TAB_A, leafId: LEAF_A, paneRuntimeId: 10, paneTitle: 'Shell A' }]
    })
    expect(events).toEqual([{ type: 'reposChanged' }])
  })
})
