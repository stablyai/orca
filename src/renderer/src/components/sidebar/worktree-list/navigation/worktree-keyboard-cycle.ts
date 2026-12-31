import { readWorkspaceHistoryEntry } from '@/store/slices/ui/workspace-navigation-workspace-entry'
import {
  isViewEntry,
  type WorktreeNavHistoryEntry
} from '@/store/slices/ui/workspace-navigation-history'
import type { RenderRow } from '../listing/render-row'
import { composeWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import {
  getWorktreeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { PinnedWorktreeDisplayPolicy } from '../../../../../../shared/sidebar-list/row-types'
import { workspaceRowKey } from '../listing/renderable-rows'
import { getFolderWorkspaceWorktree } from '../../../../../../shared/folder-workspaces/folder-workspace-worktree'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import {
  forEachRenderedWorkspaceRow,
  getRenderedWorkspaceRowsInSidebarOrder as getCyclableWorktreeRows,
  projectBotChatToRenderedWorkspaceRow,
  projectBotHeaderToRenderedWorkspaceRow,
  type RenderedWorkspaceRow
} from './worktree-sidebar-row-preference'

type CycledSidebarTarget =
  | { readonly kind: 'workspace'; readonly row: RenderedWorkspaceRow }
  | { readonly kind: 'project-window'; readonly windowKey: string; readonly key: string }

/** Resolve host ownership like activation does; raw local rows omit hostId and would fail identity matching. */
export function getCyclableRowIdentity(row: RenderedWorkspaceRow): string {
  return composeWorktreeHostIdentity(
    getWorktreeExecutionHostId(row.worktree, row.repo),
    row.worktree.id
  )
}

function resolveActiveCycleIdentity(args: {
  rows: readonly RenderedWorkspaceRow[]
  activeWorktreeId: string | null
  activeWorkspaceExecutionHostId: ExecutionHostId | null
}): string | null {
  const { rows, activeWorktreeId, activeWorkspaceExecutionHostId } = args
  if (!activeWorktreeId) {
    return null
  }
  // When a surfaced Project Bot sub-chat is active in its Bot Home, anchor cycling on that sub-chat row.
  const activeSubChat = rows.find(
    (candidate) =>
      candidate.projectBotChat?.isActive === true &&
      folderWorkspaceKey(candidate.projectBotChat.bot.folderWorkspaceId) === activeWorktreeId &&
      (!activeWorkspaceExecutionHostId ||
        candidate.projectBotChat.bot.hostId === activeWorkspaceExecutionHostId)
  )
  if (activeSubChat) {
    return getCyclableRowIdentity(activeSubChat)
  }
  if (activeWorkspaceExecutionHostId) {
    return composeWorktreeHostIdentity(activeWorkspaceExecutionHostId, activeWorktreeId)
  }
  // Host-unqualified activation names no host; the row it landed on does.
  const row = rows.find((candidate) => candidate.worktree.id === activeWorktreeId)
  return row ? getCyclableRowIdentity(row) : null
}

export function resolveCycleAnchorWorktreeId(args: {
  activeWorktreeId: string | null
  navHistory: readonly WorktreeNavHistoryEntry[]
  navHistoryIndex: number
  worktreeIds: readonly string[]
}): string | null {
  if (args.activeWorktreeId !== null) {
    return args.activeWorktreeId
  }
  const cyclable = new Set(args.worktreeIds)
  // Entries ahead of the cursor belong to forward navigation.
  for (
    let index = Math.min(args.navHistoryIndex, args.navHistory.length - 1);
    index >= 0;
    index--
  ) {
    const entry = args.navHistory[index]
    if (entry !== undefined && !isViewEntry(entry)) {
      const { worktreeId } = readWorkspaceHistoryEntry(entry)
      if (cyclable.has(worktreeId)) {
        return worktreeId
      }
    }
  }
  return null
}

export type LastActiveCycleWorkspace = {
  worktreeId: string
  executionHostId: ExecutionHostId | null
}

export function resolveCycleAnchorExecutionHostId(args: {
  anchorWorktreeId: string | null
  activeWorktreeId: string | null
  activeWorkspaceExecutionHostId: ExecutionHostId | null
  lastActiveWorkspace: LastActiveCycleWorkspace | null
}): ExecutionHostId | null {
  if (args.anchorWorktreeId === null) {
    return null
  }
  if (args.anchorWorktreeId === args.activeWorktreeId) {
    return args.activeWorkspaceExecutionHostId
  }
  return args.lastActiveWorkspace?.worktreeId === args.anchorWorktreeId
    ? args.lastActiveWorkspace.executionHostId
    : null
}

export function resolveCycledWorktreeId(args: {
  worktreeIds: readonly string[]
  activeWorktreeId: string | null
  direction: 'up' | 'down'
}): string | null {
  const { worktreeIds, direction } = args
  if (worktreeIds.length === 0) {
    return null
  }

  const currentIndex = args.activeWorktreeId ? worktreeIds.indexOf(args.activeWorktreeId) : -1
  if (currentIndex === -1) {
    // If collapse hides the active row, enter from the end appropriate to the navigation direction.
    return (direction === 'down' ? worktreeIds[0] : worktreeIds.at(-1)) ?? null
  }

  const step = direction === 'down' ? 1 : -1
  const nextIndex = (currentIndex + step + worktreeIds.length) % worktreeIds.length
  return worktreeIds[nextIndex] ?? null
}

/** The rendered row one keyboard step lands on, in exact sidebar order. */
export function resolveCycledWorkspaceRow(args: {
  rows: readonly RenderRow[]
  pinnedDisplayPolicy: PinnedWorktreeDisplayPolicy
  activeWorktreeId: string | null
  activeWorkspaceExecutionHostId: ExecutionHostId | null
  lastActiveWorkspace: LastActiveCycleWorkspace | null
  navHistory: readonly WorktreeNavHistoryEntry[]
  navHistoryIndex: number
  direction: 'up' | 'down'
}): RenderedWorkspaceRow | null {
  const worktreeRows = getCyclableWorktreeRows(args.rows, args.pinnedDisplayPolicy)
  const anchorWorktreeId = resolveCycleAnchorWorktreeId({
    activeWorktreeId: args.activeWorktreeId,
    navHistory: args.navHistory,
    navHistoryIndex: args.navHistoryIndex,
    worktreeIds: worktreeRows.map((row) => row.worktree.id)
  })
  const nextIdentity = resolveCycledWorktreeId({
    worktreeIds: worktreeRows.map(getCyclableRowIdentity),
    activeWorktreeId: resolveActiveCycleIdentity({
      rows: worktreeRows,
      activeWorktreeId: anchorWorktreeId,
      activeWorkspaceExecutionHostId: resolveCycleAnchorExecutionHostId({
        anchorWorktreeId,
        activeWorktreeId: args.activeWorktreeId,
        activeWorkspaceExecutionHostId: args.activeWorkspaceExecutionHostId,
        lastActiveWorkspace: args.lastActiveWorkspace
      })
    }),
    direction: args.direction
  })
  if (nextIdentity === null) {
    return null
  }
  return worktreeRows.find((row) => getCyclableRowIdentity(row) === nextIdentity) ?? null
}

/** All cyclable sidebar rows in exact rendered order, including collapsed popped-out project markers. */
export function getCyclableSidebarTargets(
  rows: readonly RenderRow[],
  pinnedDisplayPolicy: PinnedWorktreeDisplayPolicy
): CycledSidebarTarget[] {
  const targets: CycledSidebarTarget[] = []
  forEachRenderedWorkspaceRow(
    rows,
    pinnedDisplayPolicy,
    (row) => {
      targets.push({
        kind: 'workspace',
        row: { worktree: row.worktree, repo: row.repo, rowKey: row.rowKey }
      })
    },
    (row) => {
      targets.push({
        kind: 'workspace',
        row: {
          worktree: getFolderWorkspaceWorktree(row.folderWorkspace),
          repo: undefined,
          rowKey: workspaceRowKey(row)
        }
      })
    },
    (row) => {
      targets.push({
        kind: 'project-window',
        windowKey: row.windowKey,
        key: row.key
      })
    },
    (row) => {
      targets.push({
        kind: 'workspace',
        row: projectBotHeaderToRenderedWorkspaceRow(row)
      })
    },
    (row) => {
      targets.push({
        kind: 'workspace',
        row: projectBotChatToRenderedWorkspaceRow(row)
      })
    }
  )
  return targets
}

/** The rendered target (workspace or popped-out project marker) one keyboard step lands on. */
export function resolveCycledSidebarTarget(args: {
  rows: readonly RenderRow[]
  pinnedDisplayPolicy: PinnedWorktreeDisplayPolicy
  activeWorktreeId: string | null
  activeWorkspaceExecutionHostId: ExecutionHostId | null
  lastActiveWorkspace: LastActiveCycleWorkspace | null
  navHistory: readonly WorktreeNavHistoryEntry[]
  navHistoryIndex: number
  direction: 'up' | 'down'
}): CycledSidebarTarget | null {
  const targets = getCyclableSidebarTargets(args.rows, args.pinnedDisplayPolicy)
  if (targets.length === 0) {
    return null
  }
  const workspaceRows: RenderedWorkspaceRow[] = []
  for (const target of targets) {
    if (target.kind === 'workspace') {
      workspaceRows.push(target.row)
    }
  }
  const anchorWorktreeId = resolveCycleAnchorWorktreeId({
    activeWorktreeId: args.activeWorktreeId,
    navHistory: args.navHistory,
    navHistoryIndex: args.navHistoryIndex,
    worktreeIds: workspaceRows.map((row) => row.worktree.id)
  })
  const activeIdentity = resolveActiveCycleIdentity({
    rows: workspaceRows,
    activeWorktreeId: anchorWorktreeId,
    activeWorkspaceExecutionHostId: resolveCycleAnchorExecutionHostId({
      anchorWorktreeId,
      activeWorktreeId: args.activeWorktreeId,
      activeWorkspaceExecutionHostId: args.activeWorkspaceExecutionHostId,
      lastActiveWorkspace: args.lastActiveWorkspace
    })
  })
  const targetKeys = targets.map((target) =>
    target.kind === 'workspace' ? getCyclableRowIdentity(target.row) : target.key
  )
  const nextKey = resolveCycledWorktreeId({
    worktreeIds: targetKeys,
    activeWorktreeId: activeIdentity,
    direction: args.direction
  })
  if (nextKey === null) {
    return null
  }
  const nextIndex = targetKeys.indexOf(nextKey)
  return nextIndex !== -1 ? (targets[nextIndex] ?? null) : null
}

/** A held arrow previews its row as active before the workspace switch commits. */
export function withKeyboardPreview<
  P extends {
    activeWorktreeId: string | null
    activeWorkspaceExecutionHostId: ExecutionHostId | null
  }
>(props: P, preview: LastActiveCycleWorkspace | null): P {
  return preview
    ? {
        ...props,
        activeWorktreeId: preview.worktreeId,
        activeWorkspaceExecutionHostId: preview.executionHostId
      }
    : props
}
