// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { WorktreeLineage } from '../../../../../../shared/worktree/lineage-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { cloneDefaultWorkspaceStatuses } from '../../../../../../shared/workspace/status/workspace-statuses'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import { buildRows } from '../grouping/build-rows.test-fixture'
import { buildLineageRowProjection } from '../listing/lineage-row-projection'
import { useWorktreeRowGeometry } from '../viewport/use-row-geometry'
import type { WorktreeListVirtualizer } from '../viewport/use-virtualizer'
import { NOOP_WORKSPACE_BOARD_DRAG_PREVIEW_CALLBACK } from './drop-commit-context'
import { useWorktreeDropCommitContext } from './use-drop-commit-context'
import { useWorktreeLineageDropCommit } from './use-lineage-drop-commit'
import { useWorktreePointerDrag } from './use-pointer-drag'
import { useWorktreeDragRuntime } from './use-runtime'
import { useWorktreeDragSession } from './use-session'
import { reorderWorktrees } from './worktree-status-mutation-commands'
import { getReorderUnnestRows } from './worktree-lineage-drag-drop'

const ROW_HEIGHT = 40
const WIDTH = 280
const REPO: Repo = { id: 'repo', path: '/r', displayName: 'r', badgeColor: '#999999', addedAt: 1 }
const STATUSES = cloneDefaultWorkspaceStatuses()
const fail = (): never => {
  throw new Error('unexpected drop kind')
}

/** "id" or "id<parent" per row, in visible order. */
type Tree = readonly string[]

function rectAt(top: number, height: number): DOMRect {
  return new DOMRect(0, top, WIDTH, height)
}

/** Seeds the store with the tree and builds its sidebar rows with the real row planner. */
function seed(tree: Tree, pinnedIds: ReadonlySet<string> = new Set()) {
  const parsed = tree.map((entry) => {
    const [id, parent] = entry.split('<')
    return { id: id!, parent }
  })
  const worktrees = parsed.map(({ id }, index) =>
    makeWorktree({
      id,
      repoId: REPO.id,
      instanceId: `${id}#1`,
      displayName: id,
      isPinned: pinnedIds.has(id),
      manualOrder: (parsed.length - index) * 1000
    })
  )
  const lineageById: Record<string, WorktreeLineage> = {}
  for (const { id, parent } of parsed) {
    if (parent) {
      lineageById[id] = {
        worktreeId: id,
        worktreeInstanceId: `${id}#1`,
        parentWorktreeId: parent,
        parentWorktreeInstanceId: `${parent}#1`,
        origin: 'manual',
        capture: { source: 'manual-action', confidence: 'explicit' },
        createdAt: 1
      }
    }
  }
  // The two store actions that write over IPC record their calls instead.
  const updateWorktreesMeta = vi.fn(
    async (_updates: readonly { worktreeId: string; updates: { manualOrder?: number } }[]) => {}
  )
  const updateWorktreeLineage = vi.fn(async (_worktreeId: string, _update: unknown) => null)
  useAppStore.setState({
    sortBy: 'manual',
    worktreesByRepo: { [REPO.id]: worktrees },
    worktreeLineageById: lineageById,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the drop writes only through these two actions
    updateWorktreesMeta: updateWorktreesMeta as never,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: see above
    updateWorktreeLineage: updateWorktreeLineage as never
  })
  const repoMap = new Map([[REPO.id, REPO]])
  const worktreeMap = new Map(worktrees.map((worktree) => [worktree.id, worktree]))
  const rows = buildRows(
    'none',
    worktrees,
    repoMap,
    null,
    new Set(),
    undefined,
    STATUSES,
    'manual',
    lineageById,
    worktreeMap,
    true
  )
  return {
    worktrees,
    lineageById,
    repoMap,
    worktreeMap,
    rows,
    updateWorktreesMeta,
    updateWorktreeLineage
  }
}

/** One pointer stream: motion and release pointer ids, and whether an independent pen contact starts mid-drag. */
type DragStream = {
  motion?: 'mouse' | 'pen'
  release?: 'mouse' | 'pen'
  independentPenDown?: boolean
}

/** Drags `dragged` by its center to pointerY and drops it; returns the rank order and un-nested ids. */
function drag(
  tree: Tree,
  dragged: string,
  pointerY: number,
  {
    motion = 'mouse',
    release = 'mouse',
    independentPenDown = false,
    pinnedIds
  }: DragStream & { pinnedIds?: ReadonlySet<string> } = {}
) {
  const { worktrees, lineageById, repoMap, worktreeMap, rows, ...writes } = seed(tree, pinnedIds)
  const projection = buildLineageRowProjection(rows, 'none', false)
  // DOM measurement is the seam: the virtualizer and element rects report a 40px row each.
  const items = rows.map((_, index) => ({
    index,
    key: index,
    lane: 0,
    start: index * ROW_HEIGHT,
    end: (index + 1) * ROW_HEIGHT,
    size: ROW_HEIGHT
  }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: geometry reads only these two members
  const virtualization = {
    virtualizer: { getVirtualItems: () => items, measurementsCache: items }
  } as unknown as WorktreeListVirtualizer
  const container = document.createElement('div')
  const content = document.createElement('div')
  content.setAttribute('data-worktree-sidebar-content', '')
  container.append(content)
  document.body.append(container)
  container.getBoundingClientRect = () => rectAt(0, rows.length * ROW_HEIGHT)
  content.getBoundingClientRect = () => rectAt(0, rows.length * ROW_HEIGHT)
  const index = rows.findIndex((row) => row.type === 'item' && row.worktree.id === dragged)
  const row = rows[index]!
  if (row.type !== 'item') {
    throw new Error('no row')
  }
  const sourceRow = document.createElement('div')
  content.append(sourceRow)
  sourceRow.getBoundingClientRect = () => rectAt(index * ROW_HEIGHT, ROW_HEIGHT)

  const hook = renderHook(() => {
    const scrollRef = { current: container }
    const geometry = useWorktreeRowGeometry({ rows, projection, virtualization, scrollRef })
    const session = useWorktreeDragSession({ rows, scrollRef, geometry })
    const lineageDrop = useWorktreeLineageDropCommit({
      repoMap,
      worktreeMap,
      worktreeLineageById: lineageById,
      getWorktreeDragGroups: session.getWorktreeDragGroups,
      getSidebarRows: () => rows,
      keepsParent: geometry.keepsParent,
      captureParentRetention: geometry.captureParentRetention
    })
    const runtime = useWorktreeDragRuntime({
      worktreeDragSessionRef: session.worktreeDragSessionRef,
      statusDropAnchorsRef: session.statusDropAnchorsRef,
      onWorkspaceBoardDragPreviewCancel: () => {}
    })
    const ctx = useWorktreeDropCommitContext({
      scrollRef,
      workspaceStatuses: STATUSES,
      session,
      lineageDrop,
      runtime,
      onMoveWorktreesToStatus: fail,
      onMoveWorktreesToStatusAtIndex: fail,
      onReorderWorktrees: (reorderArgs) =>
        reorderWorktrees({ workspaceStatuses: STATUSES, sortBy: 'manual' }, reorderArgs),
      onPinWorktrees: fail
    })
    return useWorktreePointerDrag({
      ctx,
      session,
      runtime,
      scrollRef,
      markScrollMovement: () => {},
      selectedWorktreeIds: new Set(),
      selectedWorktrees: [],
      workspaceBoardOpen: false,
      onWorkspaceBoardDragPreviewStart: NOOP_WORKSPACE_BOARD_DRAG_PREVIEW_CALLBACK,
      onWorkspaceBoardDragPreviewCommit: () => {},
      onDropWorktreesOnWorkspaceBoard: fail,
      shouldShowWorkspaceBoardDropIndicator: () => false
    })
  })
  const startY = index * ROW_HEIGHT + ROW_HEIGHT / 2
  act(() =>
    hook.result.current.handleWorktreeRowPointerDown(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only these fields
      {
        button: 0,
        pointerType: 'mouse',
        pointerId: 1,
        clientX: 100,
        clientY: startY,
        target: sourceRow,
        currentTarget: sourceRow
      } as never,
      row.worktree,
      row.rowKey
    )
  )
  // WSLg/X11 can report a mouse-initiated drag's motion as a pen pointerId (3) and its release as either pointer.
  const at = { clientX: 100, clientY: pointerY, bubbles: true }
  const mouse = { ...at, pointerId: 1, pointerType: 'mouse' }
  const pen = { ...at, pointerId: 3, pointerType: 'pen' }
  if (independentPenDown) {
    act(() => {
      window.dispatchEvent(new PointerEvent('pointerdown', { ...pen, buttons: 1 }))
    })
  }
  act(() => {
    window.dispatchEvent(
      new PointerEvent('pointermove', { ...(motion === 'pen' ? pen : mouse), buttons: 1 })
    )
  })
  act(() => {
    window.dispatchEvent(
      new PointerEvent('pointerup', { ...(release === 'pen' ? pen : mouse), buttons: 0 })
    )
  })
  hook.unmount()
  container.remove()

  const rank = new Map(worktrees.map((worktree) => [worktree.id, worktree.manualOrder ?? 0]))
  for (const [updates] of writes.updateWorktreesMeta.mock.calls) {
    for (const update of updates) {
      if (update.updates.manualOrder !== undefined) {
        rank.set(update.worktreeId, update.updates.manualOrder)
      }
    }
  }
  const order = [...rank].sort((a, b) => b[1] - a[1]).map(([id]) => id)
  const unnested = writes.updateWorktreeLineage.mock.calls.map(([id]) => id)
  return { order: order.join(' '), unnested }
}

// A header row sits on top, so the tree's row n spans 40(n+1) to 40(n+2).
const SIBLINGS = ['home', 'P', 'A<P', 'B<P', 'C<P', 'D<P', 'W']
const MULTI_LEVEL = ['G', 'P<G', 'A<P', 'C<P', 'Q<G', 'Q1<Q', 'R<G', 'W']

describe('dragging a nested workspace in the sidebar', () => {
  it('reorders a child among its siblings under its parent, and un-nests it below the parent card', () => {
    // C sits at 200–240; P's card spans 80–280.
    expect(drag(SIBLINGS, 'C', 160)).toEqual({ order: 'home P A C B D W', unnested: [] })
    expect(drag(SIBLINGS, 'C', 120)).toEqual({ order: 'home P C A B D W', unnested: [] })
    expect(drag(SIBLINGS, 'C', 270)).toEqual({ order: 'home P A B D C W', unnested: [] })
    expect(drag(SIBLINGS, 'C', 290)).toEqual({ order: 'home P A B D C W', unnested: ['C'] })
  })

  it('moves a dragged parent with its whole subtree and splits no other', () => {
    // R sits at 280–320; G's card ends at 320.
    expect(drag(MULTI_LEVEL, 'P', 300)).toEqual({ order: 'G Q Q1 R P A C W', unnested: [] })
    expect(drag(MULTI_LEVEL, 'P', 330)).toEqual({ order: 'G Q Q1 R P A C W', unnested: ['P'] })
    for (let pointerY = 0; pointerY <= 360; pointerY += 10) {
      const { order } = drag(MULTI_LEVEL, 'P', pointerY)
      expect(order, `at ${pointerY}`).toMatch(/P A C/)
      expect(order, `at ${pointerY}`).toMatch(/Q Q1/)
    }
  })

  it("gives a nested parent's child no slot past that parent inside the grandparent", () => {
    for (let pointerY = 0; pointerY <= 360; pointerY += 10) {
      const order = drag(MULTI_LEVEL, 'C', pointerY).order.split(' ')
      const at = (id: string): number => order.indexOf(id)
      expect(at('C') < at('Q') || at('C') > at('R'), `${order.join(' ')} at ${pointerY}`).toBe(true)
    }
  })

  it('keeps dragging when WSLg reports the motion as a pen pointer, and drops on either release', () => {
    expect(drag(SIBLINGS, 'C', 160, { motion: 'pen' })).toEqual({
      order: 'home P A C B D W',
      unnested: []
    })
    expect(drag(SIBLINGS, 'C', 160, { motion: 'pen', release: 'pen' })).toEqual({
      order: 'home P A C B D W',
      unnested: []
    })
  })

  it('un-nests a nested child dragged out of its parent in the Pinned section', () => {
    const pinnedIds = new Set(['P'])
    const tree = ['P', 'C<P', 'W']
    // Header, P, and C occupy the first three 40px rows; P's card ends at 120.
    expect(drag(tree, 'C', 100, { pinnedIds })).toEqual({
      order: 'P C W',
      unnested: []
    })
    expect(drag(tree, 'C', 140, { pinnedIds }).unnested).toEqual(['C'])
  })

  it('keeps the parent link when a flat Pinned reorder does not show that parent', () => {
    const pinnedIds = new Set(['C', 'W'])
    // C and W share the Pinned section; P stays in the natural list, so C's pinned card is flat.
    expect(drag(['P', 'C<P', 'W'], 'C', 140, { pinnedIds })).toEqual({
      order: 'P W C',
      unnested: []
    })
  })

  it('does not adopt a pen contact that started on its own mid-drag', () => {
    expect(drag(SIBLINGS, 'C', 160, { motion: 'pen', independentPenDown: true })).toEqual({
      order: 'home P A B C D W',
      unnested: []
    })
  })
})

describe('getReorderUnnestRows', () => {
  it('un-nests only the same-id copy dropped outside its own parent', () => {
    const kept: Pick<Worktree, 'id' | 'hostId'> = { id: 'C', hostId: 'ssh:a' }
    const left: Pick<Worktree, 'id' | 'hostId'> = { id: 'C', hostId: 'ssh:b' }
    const parentOf = new Map<string, string>([
      [getWorktreeHostIdentity(kept), 'parent-a'],
      [getWorktreeHostIdentity(left), 'parent-b']
    ])
    const rows = getReorderUnnestRows({
      legacyIds: ['C'],
      pickedCopies: [kept, left],
      sourceGroupIdentities: [...parentOf.keys(), 'parent-a', 'parent-b'],
      folderParentOf: () => undefined,
      workspaceParentOf: (identity) => parentOf.get(identity),
      keepsParent: (parent) => parent === 'parent-a'
    })
    expect(rows).toEqual([left])
  })

  it('keeps the parent link when the dragged occurrence is flat in its source group', () => {
    const child: Pick<Worktree, 'id' | 'hostId'> = { id: 'C', hostId: 'local' }
    const identity = getWorktreeHostIdentity(child)
    const rows = getReorderUnnestRows({
      legacyIds: ['C'],
      pickedCopies: [child],
      sourceGroupIdentities: [identity],
      folderParentOf: () => undefined,
      workspaceParentOf: () => 'parent',
      keepsParent: () => false
    })
    expect(rows).toEqual([])
  })

  it('returns only nested host-qualified copies for mixed same-ID selections', () => {
    const flat: Pick<Worktree, 'id' | 'hostId'> = { id: 'C', hostId: 'ssh:a' }
    const nested: Pick<Worktree, 'id' | 'hostId'> = { id: 'C', hostId: 'ssh:b' }
    const nestedId = getWorktreeHostIdentity(nested)
    const rows = getReorderUnnestRows({
      legacyIds: ['C'],
      pickedCopies: [flat, nested],
      sourceGroupIdentities: [getWorktreeHostIdentity(flat), nestedId, 'parent-b'],
      folderParentOf: () => undefined,
      workspaceParentOf: (identity) => (identity === nestedId ? 'parent-b' : undefined),
      keepsParent: () => false
    })
    expect(rows).toEqual([nested])
  })
})
