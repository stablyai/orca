import {
  isViewEntry,
  type WorktreeNavHistoryEntry
} from '@/store/slices/ui/workspace-navigation-history'
import type { HostSectionRow } from '../../../../../../shared/sidebar-list/hosts/host-section-rows'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { getWorktreeIdFromVisitKey } from '@/lib/workspace/activation/worktree-visit-recency'
import {
  composeWorktreeHostIdentity,
  getExecutionHostIdFromWorktreeHostIdentity
} from '../../../../../../shared/worktree/host-qualified-identity'
import {
  getWorktreeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { PinnedWorktreeDisplayPolicy } from '../../../../../../shared/sidebar-list/row-types'
import { workspaceRowKey } from '../listing/renderable-rows'
import { getFolderWorkspaceWorktree } from '../../../../../../shared/folder-workspaces/folder-workspace-worktree'
import {
  forEachRenderedWorkspaceRow,
  getRenderedWorkspaceRowsInSidebarOrder as getCyclableWorktreeRows,
  type RenderedWorkspaceRow
} from './worktree-sidebar-row-preference'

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

export type SidebarWorkspacePreview = { row: RenderedWorkspaceRow; fromWorktreeId: string | null }

export type LastActiveCycleWorkspace = {
  worktreeId: string
  executionHostId: ExecutionHostId | null
}

type CycleOrigin = {
  activeWorktreeId: string | null
  activeWorkspaceExecutionHostId: ExecutionHostId | null
  lastActiveWorkspace?: LastActiveCycleWorkspace | null
  navHistory: readonly WorktreeNavHistoryEntry[]
  navHistoryIndex: number
  direction: 'up' | 'down'
  canOpen?: (id: string, hostId: ExecutionHostId) => boolean
  skipIdentities?: ReadonlySet<string>
}

function cycleAnchor(args: CycleOrigin, keys: readonly string[]): string | null {
  const { activeWorktreeId, activeWorkspaceExecutionHostId, lastActiveWorkspace } = args
  if (activeWorktreeId !== null) {
    return activeWorkspaceExecutionHostId
      ? composeWorktreeHostIdentity(activeWorkspaceExecutionHostId, activeWorktreeId)
      : (keys.find((key) => getWorktreeIdFromVisitKey(key) === activeWorktreeId) ?? null)
  }
  const identities = new Set(keys)
  let legacy: Map<string, string | null> | undefined
  for (let i = Math.min(args.navHistoryIndex, args.navHistory.length - 1); i >= 0; i--) {
    const entry = args.navHistory[i]
    if (isViewEntry(entry)) {
      continue
    }
    if (identities.has(entry)) {
      return entry
    }
    if (getExecutionHostIdFromWorktreeHostIdentity(entry)) {
      continue
    }
    // A legacy bare id cannot distinguish two computers in the cycle.
    if (!legacy) {
      legacy = new Map()
      for (const key of identities) {
        const id = getWorktreeIdFromVisitKey(key)
        legacy.set(id, legacy.has(id) ? null : key)
      }
    }
    const match = legacy.get(entry)
    const lastHost =
      lastActiveWorkspace?.worktreeId === entry && lastActiveWorkspace.executionHostId
    if (match && (!lastHost || match === composeWorktreeHostIdentity(lastHost, entry))) {
      return match
    }
  }
  return null
}

// Preserve the anchor's position even when that row is no longer a candidate.
export function resolveCycleTarget<T>(
  args: CycleOrigin,
  targets: readonly T[],
  keyOf: (target: T) => string
): T | null {
  const keys = targets.map(keyOf)
  const anchor = cycleAnchor(args, keys)
  const current = anchor ? keys.indexOf(anchor) : -1
  const step = args.direction === 'down' ? 1 : -1
  let index = current === -1 && step === -1 ? 0 : current
  for (let count = 0; count < keys.length; count++) {
    index = (index + step + keys.length) % keys.length
    const key = keys[index]
    if (args.skipIdentities?.has(key)) {
      continue
    }
    const host = getExecutionHostIdFromWorktreeHostIdentity(key)
    if (!host || !args.canOpen || args.canOpen(getWorktreeIdFromVisitKey(key), host)) {
      return targets[index]
    }
  }
  return null
}

type SidebarCycleArgs = CycleOrigin & {
  rows: readonly HostSectionRow[]
  pinnedDisplayPolicy: PinnedWorktreeDisplayPolicy
}

/** The rendered row one keyboard step lands on, in exact sidebar order. */
export function resolveCycledWorkspaceRow(args: SidebarCycleArgs): RenderedWorkspaceRow | null {
  return resolveCycleTarget(
    args,
    getCyclableWorktreeRows(args.rows, args.pinnedDisplayPolicy),
    getCyclableRowIdentity
  )
}

/** All cyclable sidebar rows in exact rendered order, including collapsed popped-out project markers (W26). */
export function getCyclableSidebarTargets(
  rows: readonly HostSectionRow[],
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
    }
  )
  return targets
}

/** The rendered target (workspace or popped-out project marker) one keyboard step lands on. */
export function resolveCycledSidebarTarget(args: SidebarCycleArgs): CycledSidebarTarget | null {
  return resolveCycleTarget(
    args,
    getCyclableSidebarTargets(args.rows, args.pinnedDisplayPolicy),
    (target) => (target.kind === 'workspace' ? getCyclableRowIdentity(target.row) : target.key)
  )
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
