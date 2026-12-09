import type {
  AutomaticSwitchTerminalAdapter,
  AutomaticSwitchTerminalPane
} from '../../../providers/accounts/automatic-switch-adapter'

export type AutomaticPaneHolderSnapshot = {
  target: string | null
  ptyIds: Set<string>
  sessionByPty: Map<string, string | null>
  holders: Map<string, number>
}

export async function scanAutomaticPaneHolders(
  terminal: AutomaticSwitchTerminalAdapter,
  target: string | null
): Promise<{
  panes: readonly AutomaticSwitchTerminalPane[]
  snapshot: AutomaticPaneHolderSnapshot
}> {
  const ptyIds = new Set(terminal.ptyIds?.())
  const panes = await terminal.panes()
  const sessionByPty = new Map<string, string | null>()
  const holders = new Map<string, number>()
  for (const pane of panes) {
    ptyIds.add(pane.pty.ptyId)
    const id = pane.session?.id ?? null
    sessionByPty.set(pane.pty.ptyId, id)
    if (id !== null) {
      holders.set(id, (holders.get(id) ?? 0) + 1)
    }
  }
  return { panes, snapshot: { target, ptyIds, sessionByPty, holders } }
}

export function isSnapshotValidForPane(
  snapshot: AutomaticPaneHolderSnapshot | undefined,
  terminal: AutomaticSwitchTerminalAdapter,
  pane: AutomaticSwitchTerminalPane,
  target: string | null
): boolean {
  const sessionId = pane.session?.id
  if (
    !snapshot ||
    !sessionId ||
    snapshot.target !== target ||
    snapshot.sessionByPty.get(pane.pty.ptyId) !== sessionId ||
    (snapshot.holders.get(sessionId) ?? 0) > 1
  ) {
    return false
  }
  if (terminal.ptyIds) {
    for (const id of terminal.ptyIds()) {
      if (!snapshot.ptyIds.has(id)) {
        return false
      }
    }
  }
  if (terminal.sessionRowPaneKeys) {
    for (const key of terminal.sessionRowPaneKeys(sessionId)) {
      if (key !== pane.paneKey) {
        return false
      }
    }
  }
  return true
}

export function noteHolderSnapshotRestarted(
  snapshot: AutomaticPaneHolderSnapshot | undefined,
  previousPtyId: string,
  nextPtyId: string
): void {
  if (!snapshot) {
    return
  }
  snapshot.ptyIds.delete(previousPtyId)
  snapshot.ptyIds.add(nextPtyId)
  if (snapshot.sessionByPty.has(previousPtyId)) {
    snapshot.sessionByPty.set(nextPtyId, snapshot.sessionByPty.get(previousPtyId) ?? null)
    snapshot.sessionByPty.delete(previousPtyId)
  }
}
