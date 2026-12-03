import {
  isViewEntry,
  type WorktreeNavHistoryEntry
} from '@/store/slices/ui/workspace-navigation-history'
import type { HostSectionRow } from '../../../../../../shared/sidebar-list/hosts/host-section-rows'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { composeWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import {
  getWorktreeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { PinnedWorktreeDisplayPolicy } from '../../../../../../shared/sidebar-list/row-types'
import { PINNED_GROUP_KEY } from '../../../../../../shared/sidebar-list/sections/group-keys'
import {
  getFolderWorkspaceHostIdentity,
  getFolderWorkspaceWorktree
} from '../../../../../../shared/folder-workspaces/folder-workspace-worktree'
import type { RenderedWorkspaceRow } from './worktree-sidebar-row-preference'
import { getRenderedWorkspaceRowsInSidebarOrder as getCyclableWorktreeRows } from './worktree-sidebar-row-preference'

export type CycledSidebarTarget =
  | { readonly kind: 'workspace'; readonly row: RenderedWorkspaceRow }
  | { readonly kind: 'project-window'; readonly windowKey: string; readonly key: string }

/** Resolve host ownership like activation does; raw local rows omit hostId and would fail identity matching. */
export function getCyclableRowIdentity(row: RenderedWorkspaceRow): string {
  return composeWorktreeHostIdentity(
    getWorktreeExecutionHostId(row.worktree, row.repo),
    row.worktree.id
  )
}

export function resolveActiveCycleIdentity(args: {
  rows: readonly RenderedWorkspaceRow[]
  activeWorktreeId: string | null
  activeWorkspaceExecutionHostId: ExecutionHostId | null
}): string | null {
  const { rows, activeWorktreeId, activeWorkspaceExecutionHostId } = args
  if (!activeWorktreeId) {
    return null
  }
  if (activeWorkspaceExecutionHostId) {
    return composeWorktreeHostIdentity(activeWorkspaceExecutionHostId, activeWorktreeId)
  }
  // Host-unqualified activation names no host; the row it landed on does.
  const row = rows.find((candidate) => candidate.worktree.id === activeWorktreeId)
  return row ? getCyclableRowIdentity(row) : null
}

/** Use rendered sidebar rows so collapsed groups and hosts also leave the keyboard cycle. */
export function getCyclableWorktreeIds(
  rows: readonly HostSectionRow[],
  pinnedDisplayPolicy: PinnedWorktreeDisplayPolicy
): string[] {
  const ids: string[] = []
  const seen = new Set<string>()
  for (const row of getCyclableWorktreeRows(rows, pinnedDisplayPolicy)) {
    const identity = getCyclableRowIdentity(row)
    if (seen.has(identity)) {
      continue
    }
    seen.add(identity)
    ids.push(row.worktree.id)
  }
  return ids
}

export function getCyclableWorktrees(
  rows: readonly HostSectionRow[],
  pinnedDisplayPolicy: PinnedWorktreeDisplayPolicy
): Worktree[] {
  return getCyclableWorktreeRows(rows, pinnedDisplayPolicy).map((row) => row.worktree)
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
    if (entry !== undefined && !isViewEntry(entry) && cyclable.has(entry)) {
      return entry
    }
  }
  return null
}

export type SidebarWorkspacePreview = { row: RenderedWorkspaceRow; fromWorktreeId: string | null }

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
  rows: readonly HostSectionRow[]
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

/** All cyclable sidebar rows in exact rendered order, including collapsed popped-out project markers (W26). */
export function getCyclableSidebarTargets(
  rows: readonly HostSectionRow[],
  pinnedDisplayPolicy: PinnedWorktreeDisplayPolicy
): CycledSidebarTarget[] {
  let nonPinnedIdentities: Set<string> | null = null
  if (pinnedDisplayPolicy !== 'single-location') {
    let hasPinned = false
    for (const row of rows) {
      if (row.type === 'item' && row.sectionKey === PINNED_GROUP_KEY) {
        hasPinned = true
        break
      }
    }
    if (hasPinned) {
      nonPinnedIdentities = new Set<string>()
      for (const row of rows) {
        if (row.type === 'item' && row.sectionKey !== PINNED_GROUP_KEY) {
          nonPinnedIdentities.add(
            composeWorktreeHostIdentity(
              getWorktreeExecutionHostId(row.worktree, row.repo),
              row.worktree.id
            )
          )
        }
      }
    }
  }

  const emitted = new Set<string>()
  const targets: CycledSidebarTarget[] = []
  for (const row of rows) {
    if (row.type === 'item') {
      const identity = composeWorktreeHostIdentity(
        getWorktreeExecutionHostId(row.worktree, row.repo),
        row.worktree.id
      )
      if (
        nonPinnedIdentities !== null &&
        row.sectionKey === PINNED_GROUP_KEY &&
        nonPinnedIdentities.has(identity)
      ) {
        continue
      }
      if (emitted.has(identity)) {
        continue
      }
      emitted.add(identity)
      targets.push({
        kind: 'workspace',
        row: { worktree: row.worktree, repo: row.repo, rowKey: row.rowKey }
      })
    } else if (row.type === 'folder-workspace') {
      targets.push({
        kind: 'workspace',
        row: {
          worktree: getFolderWorkspaceWorktree(row.folderWorkspace),
          repo: undefined,
          rowKey: getFolderWorkspaceHostIdentity(row.folderWorkspace)
        }
      })
    } else if (row.type === 'project-window-marker') {
      targets.push({
        kind: 'project-window',
        windowKey: row.windowKey,
        key: row.key
      })
    }
  }
  return targets
}

/** The rendered target (workspace or popped-out project marker) one keyboard step lands on. */
export function resolveCycledSidebarTarget(args: {
  rows: readonly HostSectionRow[]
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
