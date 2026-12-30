import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
import { indexFloatingSnapshotPtyBindings } from './floating-snapshot-pty-bindings'
import type { PtyRecordWriter } from './pty-record-writer'
import type { PtyRegistryDeps } from './pty-registry-contract'

type LivenessDeps = Pick<PtyRegistryDeps, 'records' | 'ptyHost' | 'agents' | 'tabs' | 'pruning'>

/** Asks the terminal host about each floating terminal; null when it cannot answer for all of them. */
export function refreshFloatingLiveness(
  deps: LivenessDeps,
  writer: PtyRecordWriter
): Set<string> | null {
  const { records, ptyHost, agents, tabs, pruning } = deps
  const controller = ptyHost.ptyController
  if (!controller?.hasPty) {
    return null
  }
  const savedPtyIds = new Set(
    indexFloatingSnapshotPtyBindings(
      tabs.mobileSessionTabsByWorktree.get(FLOATING_TERMINAL_WORKTREE_ID),
      (tab) => tabs.getMobileTerminalPaneKey(tab)
    ).keys()
  )
  const liveness = readLiveness(
    controller.hasPty.bind(controller),
    floatingPtyIds(records, savedPtyIds)
  )
  if (!liveness) {
    return null
  }

  const livePtyIds = new Set<string>()
  for (const [ptyId, live] of liveness) {
    const known = records.ptysById.get(ptyId)
    if (!live) {
      if (known && !records.leafExistsForPty(ptyId)) {
        records.terminalIdentity.setPtyConnected(known, false)
        known.disconnectedAt ??= Date.now()
      }
      continue
    }
    livePtyIds.add(ptyId)
    // A restored daemon terminal needs a record before a phone can be given a handle to it.
    const pty =
      known ??
      (savedPtyIds.has(ptyId)
        ? writer.record(ptyId, FLOATING_TERMINAL_WORKTREE_ID, { connected: true })
        : null)
    if (pty) {
      records.terminalIdentity.setPtyConnected(pty, true)
      pty.disconnectedAt = null
      ptyHost.markPtyLivenessLive(ptyId)
      void agents.ptyForegroundAgent.refresh(ptyId)
    }
  }
  pruning.pruneDisconnectedPtyRecords()
  return livePtyIds
}

function floatingPtyIds(
  records: LivenessDeps['records'],
  savedPtyIds: ReadonlySet<string>
): Set<string> {
  const ptyIds = new Set(savedPtyIds)
  for (const pty of records.ptysById.values()) {
    if (pty.worktreeId === FLOATING_TERMINAL_WORKTREE_ID) {
      ptyIds.add(pty.ptyId)
    }
  }
  for (const leaf of records.leaves.values()) {
    if (leaf.worktreeId === FLOATING_TERMINAL_WORKTREE_ID && leaf.ptyId) {
      ptyIds.add(leaf.ptyId)
    }
  }
  return ptyIds
}

function readLiveness(
  hasPty: (ptyId: string) => boolean | null,
  ptyIds: Iterable<string>
): Map<string, boolean> | null {
  const liveness = new Map<string, boolean>()
  try {
    for (const ptyId of ptyIds) {
      const live = hasPty(ptyId)
      if (live === null) {
        return null
      }
      liveness.set(ptyId, live)
    }
  } catch {
    return null
  }
  return liveness
}
