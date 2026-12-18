import { parseAppSshPtyId } from '../../../../shared/remote-runtime/ssh/ssh-pty-id'
import { isProvenProcessExit } from '../../../../shared/terminal/pty/lifecycle/terminal-exit-cause'
import type { RuntimePtyController } from '../../terminal/lifecycle/runtime-pty-controller-contract'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import type { RuntimeMobileSessionTerminalTab as Row } from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { RuntimeMobileSessionTabsSnapshot as Snapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'

type Lookup = () => RuntimePtyWorktreeRecord | null

function exited(pty: RuntimePtyWorktreeRecord): boolean {
  return !pty.connected && pty.lastExitCode != null && isProvenProcessExit(pty.lastExitCode)
}

export async function stopMobileTerminalPane(
  controller: RuntimePtyController | null,
  lookup: Lookup,
  snapshotId: () => string | null | undefined,
  rendererOwned = false,
  current: () => boolean = () => true
): Promise<boolean> {
  if (!current()) {
    return false
  }
  const pty = lookup()
  const id = pty?.ptyId ?? snapshotId()
  if (!id) {
    return true
  }
  if (pty?.connectionId || parseAppSshPtyId(id)) {
    // Detached SSH close records a durable tombstone even when the relay is unreachable.
    if (pty || !rendererOwned) {
      controller?.kill(id)
    }
    return true
  }
  if (!pty) {
    // Snapshot IDs alone cannot authorize a kill or prove a missing pane's shell exited.
    const live = await controller?.probePtyLiveness?.(id).catch(() => null)
    return live === false && current() && snapshotId() === id && !lookup()
  }
  if (exited(pty)) {
    return true
  }
  const { incarnationId } = pty
  const matches = (live: ReturnType<Lookup>) =>
    live?.ptyId === id && live.incarnationId === incarnationId
  const stopped = await controller
    ?.stopIfCurrent?.(id, () => current() && matches(lookup()), incarnationId ?? undefined)
    .catch(() => false)
  const live = lookup()
  if (!current() || (live && !matches(live))) {
    return false
  }
  return !!stopped || (matches(pty) && exited(pty)) || (!!live && exited(live))
}

export function publishedPtyId(row: Row): string | undefined {
  return row.ptyId ?? row.parentLayout?.ptyIdsByLeafId?.[row.leafId] ?? undefined
}

/** Read through the latest publication on every side of a wait. An exit can remove the old
 * binding, but a different binding at the same coordinates is never part of this close. */
export function captureMobileTerminalPane(
  tab: Row,
  snapshot: () => Snapshot | undefined,
  find: (row: Row) => RuntimePtyWorktreeRecord | null,
  sessions: () => readonly WorkspaceSessionState[]
) {
  const { parentTabId, leafId, id } = tab
  const instance = snapshot()?.worktreeInstanceId
  const row = () =>
    snapshot()?.tabs.find(
      (item): item is Row =>
        item.type === 'terminal' && item.parentTabId === parentTabId && item.leafId === leafId
    )
  // A mismatched incarnation must be distinguishable from a missing runtime record.
  const lookup = () => {
    const published = row()
    return published ? find({ ...published, incarnationId: undefined }) : null
  }
  const original = find(tab)
  const ptyId = publishedPtyId(tab) ?? original?.ptyId
  const incarnation = tab.incarnationId ?? original?.incarnationId
  const sameBinding = (boundId?: string | null, boundIncarnation?: string | null) =>
    (!boundId || boundId === ptyId) && (!boundIncarnation || boundIncarnation === incarnation)
  const current = () => {
    const published = row()
    const live = lookup()
    return (
      snapshot()?.worktreeInstanceId === instance &&
      (!published ||
        (published.id === id &&
          sameBinding(published.ptyId, published.incarnationId) &&
          sameBinding(published.parentLayout?.ptyIdsByLeafId?.[leafId]))) &&
      (!live || (live.ptyId === ptyId && live.incarnationId === incarnation)) &&
      sessions().every((session) =>
        sameBinding(
          session.terminalLayoutsByTabId?.[parentTabId]?.ptyIdsByLeafId?.[leafId],
          session.terminalPtyIncarnationsByPaneKey?.[`${parentTabId}:${leafId}`]
        )
      )
    )
  }
  return {
    current,
    ptyId,
    stop: async (
      controller: RuntimePtyController | null,
      rendererOwned: boolean,
      allowed = () => true
    ) => {
      const present = row()
      if (!present || (ptyId && !publishedPtyId(present) && !lookup())) {
        return false
      }
      return stopMobileTerminalPane(
        controller,
        lookup,
        () => ptyId,
        rendererOwned,
        () => current() && allowed()
      )
    }
  }
}
