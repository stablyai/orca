// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import {
  addHostSectionRows,
  type HostSectionOption,
  type HostSectionRow
} from '../../../../../../shared/sidebar-list/hosts/host-section-rows'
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

const ROW_HEIGHT = 40
const WIDTH = 280
const REPO: Repo = { id: 'repo', path: '/r', displayName: 'r', badgeColor: '#999999', addedAt: 1 }
const REMOTE_HOST: ExecutionHostId = 'runtime:remote-1'
const STATUSES = cloneDefaultWorkspaceStatuses()
const HOST_OPTIONS: readonly HostSectionOption[] = [
  {
    id: 'local',
    kind: 'local',
    label: 'Local',
    isDefaultLocalLabel: true,
    detail: 'This computer',
    health: 'local'
  },
  {
    id: REMOTE_HOST,
    kind: 'runtime',
    label: 'Remote Devbox',
    detail: 'Remote',
    health: 'available'
  }
]
const fail = (): never => {
  throw new Error('unexpected drop kind')
}

function rectAt(top: number, height: number): DOMRect {
  return new DOMRect(0, top, WIDTH, height)
}

function mountHostSectionedDrag(args: {
  rows: HostSectionRow[]
  groupBy: 'none' | 'repo'
  repoMap: Map<string, Repo>
  worktrees: readonly Worktree[]
}) {
  const { rows, groupBy, repoMap, worktrees } = args
  const worktreeMap = new Map(worktrees.map((worktree) => [worktree.id, worktree]))
  const projection = buildLineageRowProjection(rows, groupBy, false)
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

  const hook = renderHook(() => {
    const scrollRef = { current: container }
    const geometry = useWorktreeRowGeometry({ rows, projection, virtualization, scrollRef })
    const session = useWorktreeDragSession({ rows, scrollRef, geometry })
    const lineageDrop = useWorktreeLineageDropCommit({
      repoMap,
      worktreeMap,
      worktreeLineageById: {},
      getWorktreeDragGroups: session.getWorktreeDragGroups,
      getSidebarRows: () => rows,
      keepsParent: geometry.keepsParent,
      captureParentRetention: geometry.captureParentRetention
    })
    const runtime = useWorktreeDragRuntime({
      worktreeDragSessionRef: session.worktreeDragSessionRef,
      statusDropAnchorsRef: session.statusDropAnchorsRef,
      onWorkspaceBoardDragPreviewCancel: () => {},
      setWorktreeLift: () => {}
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
      worktreeLift: null,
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

  return { container, content, hook }
}

function dispatchPointerDrag(args: {
  handleWorktreeRowPointerDown: ReturnType<
    typeof useWorktreePointerDrag
  >['handleWorktreeRowPointerDown']
  sourceRowEl: HTMLDivElement
  worktree: Worktree
  rowKey: string
  startY: number
  endY: number
}): void {
  act(() =>
    args.handleWorktreeRowPointerDown(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handler reads only these fields
      {
        button: 0,
        pointerType: 'mouse',
        pointerId: 1,
        clientX: 100,
        clientY: args.startY,
        target: args.sourceRowEl,
        currentTarget: args.sourceRowEl
      } as never,
      args.worktree,
      args.rowKey
    )
  )
  act(() => {
    window.dispatchEvent(
      new PointerEvent('pointermove', {
        clientX: 100,
        clientY: args.endY,
        pointerId: 1,
        pointerType: 'mouse',
        buttons: 1,
        bubbles: true
      })
    )
  })
  act(() => {
    window.dispatchEvent(
      new PointerEvent('pointerup', {
        clientX: 100,
        clientY: args.endY,
        pointerId: 1,
        pointerType: 'mouse',
        buttons: 0,
        bubbles: true
      })
    )
  })
}

describe('host-sectioned remote workspace drag reorder and nesting', () => {
  const originalStoreState = useAppStore.getState()

  afterEach(() => {
    useAppStore.setState(originalStoreState, true)
  })

  function dragToReorder(args: {
    groupBy: 'none' | 'repo'
    draggedId: string
    draggedHostId: ExecutionHostId
    targetRowId: string
    targetHostId: ExecutionHostId
    placeAboveTarget: boolean
  }) {
    const worktrees = [
      makeWorktree({
        id: 'L1',
        repoId: REPO.id,
        hostId: 'local',
        displayName: 'L1',
        manualOrder: 4000
      }),
      makeWorktree({
        id: 'L2',
        repoId: REPO.id,
        hostId: 'local',
        displayName: 'L2',
        manualOrder: 3000
      }),
      makeWorktree({
        id: 'R1',
        repoId: REPO.id,
        hostId: REMOTE_HOST,
        displayName: 'R1',
        manualOrder: 2000
      }),
      makeWorktree({
        id: 'R2',
        repoId: REPO.id,
        hostId: REMOTE_HOST,
        displayName: 'R2',
        manualOrder: 1000
      })
    ]
    const updateWorktreesMeta = vi.fn(
      async (
        _updates: readonly {
          worktreeId: string
          executionHostId?: ExecutionHostId
          updates: { manualOrder?: number }
        }[]
      ) => {}
    )
    useAppStore.setState({
      sortBy: 'manual',
      worktreesByRepo: { [REPO.id]: worktrees },
      worktreeLineageById: {},
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: drop writes only through updateWorktreesMeta
      updateWorktreesMeta: updateWorktreesMeta as never
    })
    const repoMap = new Map([[REPO.id, REPO]])
    const worktreeMap = new Map(worktrees.map((worktree) => [worktree.id, worktree]))
    const baseRows = buildRows(
      args.groupBy,
      worktrees,
      repoMap,
      null,
      new Set(),
      undefined,
      STATUSES,
      'manual',
      {},
      worktreeMap,
      false
    )
    const rows = addHostSectionRows({
      rows: baseRows,
      hostOptions: HOST_OPTIONS,
      workspaceHostScope: 'all',
      visibleWorkspaceHostIds: ['local', REMOTE_HOST],
      defaultHostId: 'local',
      localHostLabel: 'Local'
    })
    const draggedIndex = rows.findIndex(
      (row) =>
        row.type === 'item' &&
        row.worktree.id === args.draggedId &&
        row.worktree.hostId === args.draggedHostId
    )
    const targetIndex = rows.findIndex(
      (row) =>
        row.type === 'item' &&
        row.worktree.id === args.targetRowId &&
        row.worktree.hostId === args.targetHostId
    )
    const draggedRow = rows[draggedIndex]
    if (!draggedRow || draggedRow.type !== 'item' || targetIndex === -1) {
      throw new Error('missing expected host-sectioned item rows')
    }

    const { container, content, hook } = mountHostSectionedDrag({
      rows,
      groupBy: args.groupBy,
      repoMap,
      worktrees
    })
    const sourceRowEl = document.createElement('div')
    content.append(sourceRowEl)
    sourceRowEl.getBoundingClientRect = () => rectAt(draggedIndex * ROW_HEIGHT, ROW_HEIGHT)

    dispatchPointerDrag({
      handleWorktreeRowPointerDown: hook.result.current.handleWorktreeRowPointerDown,
      sourceRowEl,
      worktree: draggedRow.worktree,
      rowKey: draggedRow.rowKey,
      startY: draggedIndex * ROW_HEIGHT + ROW_HEIGHT / 2,
      endY: args.placeAboveTarget
        ? targetIndex * ROW_HEIGHT + 4
        : (targetIndex + 1) * ROW_HEIGHT - 4
    })
    hook.unmount()
    container.remove()

    const rankByKey = new Map(
      worktrees.map((worktree) => [getWorktreeHostIdentity(worktree), worktree.manualOrder ?? 0])
    )
    for (const [updates] of updateWorktreesMeta.mock.calls) {
      for (const update of updates) {
        if (update.updates.manualOrder !== undefined) {
          rankByKey.set(
            getWorktreeHostIdentity({
              id: update.worktreeId,
              hostId: update.executionHostId
            }),
            update.updates.manualOrder
          )
        }
      }
    }
    const orderedForHost = (hostId: ExecutionHostId) =>
      worktrees
        .filter((worktree) => worktree.hostId === hostId)
        .sort(
          (a, b) =>
            (rankByKey.get(getWorktreeHostIdentity(b)) ?? 0) -
            (rankByKey.get(getWorktreeHostIdentity(a)) ?? 0)
        )
        .map((worktree) => worktree.id)
    return {
      localOrder: orderedForHost('local'),
      remoteOrder: orderedForHost(REMOTE_HOST)
    }
  }

  it('reorders remote workspaces in a host-sectioned sidebar without colliding with local headers', () => {
    expect(
      dragToReorder({
        groupBy: 'none',
        draggedId: 'R2',
        draggedHostId: REMOTE_HOST,
        targetRowId: 'R1',
        targetHostId: REMOTE_HOST,
        placeAboveTarget: true
      })
    ).toEqual({
      localOrder: ['L1', 'L2'],
      remoteOrder: ['R2', 'R1']
    })

    expect(
      dragToReorder({
        groupBy: 'repo',
        draggedId: 'R2',
        draggedHostId: REMOTE_HOST,
        targetRowId: 'R1',
        targetHostId: REMOTE_HOST,
        placeAboveTarget: true
      })
    ).toEqual({
      localOrder: ['L1', 'L2'],
      remoteOrder: ['R2', 'R1']
    })
  })

  it('nests a remote workspace dragged onto another remote workspace, including from a single-item section', () => {
    const repoA: Repo = {
      id: 'repo-a',
      path: '/remote/a',
      displayName: 'a',
      badgeColor: '#999999',
      addedAt: 1,
      executionHostId: REMOTE_HOST
    }
    const repoB: Repo = {
      id: 'repo-b',
      path: '/remote/b',
      displayName: 'b',
      badgeColor: '#888888',
      addedAt: 2,
      executionHostId: REMOTE_HOST
    }
    const worktrees = [
      makeWorktree({
        id: 'L1',
        repoId: REPO.id,
        hostId: 'local',
        displayName: 'L1',
        manualOrder: 4000
      }),
      makeWorktree({
        id: 'R1',
        repoId: repoA.id,
        hostId: REMOTE_HOST,
        displayName: 'R1',
        manualOrder: 3000
      }),
      makeWorktree({
        id: 'R2',
        repoId: repoB.id,
        hostId: REMOTE_HOST,
        displayName: 'R2',
        manualOrder: 2000
      })
    ]
    const assignWorktreeParent = vi.fn(
      async (
        _worktreeId: string,
        _args: { parentWorktreeId?: string; executionHostId?: string }
      ) => {}
    )
    const updateWorktreesMeta = vi.fn(async () => {})
    useAppStore.setState({
      sortBy: 'manual',
      worktreesByRepo: {
        [REPO.id]: [worktrees[0]!],
        [repoA.id]: [worktrees[1]!],
        [repoB.id]: [worktrees[2]!]
      },
      worktreeLineageById: {},
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: drop writes only through these actions
      assignWorktreeParent: assignWorktreeParent as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: see above
      updateWorktreesMeta: updateWorktreesMeta as never
    })
    const repoMap = new Map([
      [REPO.id, REPO],
      [repoA.id, repoA],
      [repoB.id, repoB]
    ])
    const worktreeMap = new Map(worktrees.map((worktree) => [worktree.id, worktree]))
    const baseRows = buildRows(
      'repo',
      worktrees,
      repoMap,
      null,
      new Set(),
      undefined,
      STATUSES,
      'manual',
      {},
      worktreeMap,
      true
    )
    const rows = addHostSectionRows({
      rows: baseRows,
      hostOptions: HOST_OPTIONS,
      workspaceHostScope: 'all',
      visibleWorkspaceHostIds: ['local', REMOTE_HOST],
      defaultHostId: 'local',
      localHostLabel: 'Local'
    })
    const draggedIndex = rows.findIndex(
      (row) =>
        row.type === 'item' && row.worktree.id === 'R2' && row.worktree.hostId === REMOTE_HOST
    )
    const targetIndex = rows.findIndex(
      (row) =>
        row.type === 'item' && row.worktree.id === 'R1' && row.worktree.hostId === REMOTE_HOST
    )
    const draggedRow = rows[draggedIndex]
    const targetRow = rows[targetIndex]
    if (!draggedRow || draggedRow.type !== 'item' || !targetRow || targetRow.type !== 'item') {
      throw new Error('missing remote rows for drag-to-nest')
    }

    const { container, content, hook } = mountHostSectionedDrag({
      rows,
      groupBy: 'repo',
      repoMap,
      worktrees
    })
    const sourceRowEl = document.createElement('div')
    content.append(sourceRowEl)
    sourceRowEl.getBoundingClientRect = () => rectAt(draggedIndex * ROW_HEIGHT, ROW_HEIGHT)

    const targetRowEl = document.createElement('div')
    targetRowEl.setAttribute('data-worktree-drag-id', targetRow.worktree.id)
    targetRowEl.setAttribute(
      'data-worktree-host-identity',
      getWorktreeHostIdentity(targetRow.worktree)
    )
    const targetContentEl = document.createElement('div')
    targetContentEl.setAttribute('data-worktree-card-parent-content', '')
    targetContentEl.getBoundingClientRect = () => rectAt(targetIndex * ROW_HEIGHT, ROW_HEIGHT)
    targetRowEl.append(targetContentEl)
    content.append(targetRowEl)

    const prevElementFromPoint = document.elementFromPoint
    document.elementFromPoint = () => targetContentEl
    try {
      dispatchPointerDrag({
        handleWorktreeRowPointerDown: hook.result.current.handleWorktreeRowPointerDown,
        sourceRowEl,
        worktree: draggedRow.worktree,
        rowKey: draggedRow.rowKey,
        startY: draggedIndex * ROW_HEIGHT + ROW_HEIGHT / 2,
        endY: targetIndex * ROW_HEIGHT + ROW_HEIGHT / 2
      })
      hook.unmount()
    } finally {
      document.elementFromPoint = prevElementFromPoint
      container.remove()
    }

    expect(assignWorktreeParent).toHaveBeenCalledWith('R2', {
      parentWorktreeId: 'R1',
      executionHostId: REMOTE_HOST
    })
  })
})
