import type {
  WorkspaceSessionPatch,
  WorkspaceSessionState
} from '../../../../shared/workspace-session/workspace-session-state-types'
import {
  collectTerminalScrollbackSnapshotRefs,
  deleteTerminalScrollbackSnapshotSync,
  type TerminalScrollbackSnapshotStorage
} from '../../../pty/scrollback/terminal-scrollback-snapshots'

// Exclude local-only scrollback: normalization lacks renderer attribution and would strip valid leaf buffers.
const WORKSPACE_SESSION_PATCH_FULL_NORMALIZATION_KEYS = new Set<keyof WorkspaceSessionState>([
  'tabsByWorktree',
  'terminalLayoutsByTabId'
])

export function workspaceSessionPatchNeedsFullNormalization(patch: WorkspaceSessionPatch): boolean {
  return Object.keys(patch).some((key) =>
    WORKSPACE_SESSION_PATCH_FULL_NORMALIZATION_KEYS.has(key as keyof WorkspaceSessionState)
  )
}

/** deleteRemovedTerminalScrollbackSnapshots for a write that only replaced some rows: reads the
 *  rest of `next` only when a replaced row held a snapshot. */
export function deleteReplacedRowTerminalScrollbackSnapshots(
  prior: WorkspaceSessionState,
  next: WorkspaceSessionState,
  storage?: TerminalScrollbackSnapshotStorage,
  retainedRefs: () => ReadonlySet<string> = () => new Set()
): void {
  const candidates: string[] = []
  const nextLayouts = next.terminalLayoutsByTabId ?? {}
  for (const [tabId, layout] of Object.entries(prior.terminalLayoutsByTabId ?? {})) {
    if (nextLayouts[tabId] !== layout) {
      candidates.push(...Object.values(layout.scrollbackRefsByLeafId ?? {}))
    }
  }
  if (candidates.length === 0) {
    return
  }
  const nextRefs = collectTerminalScrollbackSnapshotRefs(next)
  const retained = retainedRefs()
  for (const ref of new Set(candidates)) {
    if (!nextRefs.has(ref) && !retained.has(ref)) {
      deleteTerminalScrollbackSnapshotSync(ref, storage)
    }
  }
}

export function deleteRemovedTerminalScrollbackSnapshots(
  prior: WorkspaceSessionState | undefined,
  next: WorkspaceSessionState,
  storage?: TerminalScrollbackSnapshotStorage,
  /** Pending migration exports retain refs even after their session rows disappear. */
  retainedRefs: ReadonlySet<string> = new Set()
): void {
  if (!prior) {
    return
  }
  const nextRefs = collectTerminalScrollbackSnapshotRefs(next)
  for (const ref of collectTerminalScrollbackSnapshotRefs(prior)) {
    if (!nextRefs.has(ref) && !retainedRefs.has(ref)) {
      deleteTerminalScrollbackSnapshotSync(ref, storage)
    }
  }
}
