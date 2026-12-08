import {
  ptyFiledIn,
  ptyInList,
  type PtyList,
  type RuntimePtyWorktreeRecord
} from '../records/runtime-terminal-state-records'
import {
  worktreePtyBelongsToHost,
  type WorktreePtyHostFence
} from '../../workspaces/removal/worktree-pty-host-fence'

export type WorktreePtyCollectionRecord = Pick<
  RuntimePtyWorktreeRecord,
  'ptyId' | 'worktreeId' | 'connectionId' | 'connected' | 'worktreeInferredFromCwd'
>

/** The terminals a worktree stop targets in one list: every pane's terminal plus every connected PTY
 *  record. */
export function collectWorktreePtyIds(
  leaves: Iterable<{ worktreeId: string; ptyId: string | null }>,
  ptysById: ReadonlyMap<string, WorktreePtyCollectionRecord>,
  worktreeId: string,
  hostFence: WorktreePtyHostFence,
  list: PtyList | 'every',
  includeDisconnected = false
): Set<string> {
  const ptyIds = new Set<string>()
  for (const leaf of leaves) {
    if (!leaf.ptyId) {
      continue
    }
    const record = ptysById.get(leaf.ptyId)
    if (
      ptyInList(record, list) &&
      ptyFiledIn(leaf.worktreeId, worktreeId, list) &&
      worktreePtyBelongsToHost(leaf.ptyId, record?.connectionId, hostFence)
    ) {
      ptyIds.add(leaf.ptyId)
    }
  }
  for (const pty of ptysById.values()) {
    if (
      ptyFiledIn(pty.worktreeId, worktreeId, list) &&
      !pty.worktreeInferredFromCwd &&
      (includeDisconnected || pty.connected) &&
      worktreePtyBelongsToHost(pty.ptyId, pty.connectionId, hostFence)
    ) {
      ptyIds.add(pty.ptyId)
    }
  }
  return ptyIds
}

/** Drops PTYs whose workspace only a cwd guess named; worktree-scoped stops never act on one (#36716). */
export function withoutCwdGuesses(
  ptysById: ReadonlyMap<string, RuntimePtyWorktreeRecord>,
  ptyIds: ReadonlySet<string>
): Set<string> {
  return new Set([...ptyIds].filter((ptyId) => !ptysById.get(ptyId)?.worktreeInferredFromCwd))
}
