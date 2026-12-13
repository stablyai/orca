import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import type { PtyPaneOf } from '../../terminal/surface/pty-pane-query'

export type CollectedConnectedPtyEvidence = {
  tabIds: Set<string>
  paneKeys: Set<string>
  ptyIdByTerminalHandle: Map<string, string>
  terminalHandleByPaneKey: Map<string, string>
  cliCreatedPtyIds: Set<string>
  cliCreatedPaneKeys: Set<string>
}

export function collectConnectedPtyEvidence(args: {
  ptysById: ReadonlyMap<string, RuntimePtyWorktreeRecord>
  paneOf: PtyPaneOf
  getTerminalHandlesForPty: (ptyId: string) => readonly string[]
}): CollectedConnectedPtyEvidence {
  const connectedPtyEvidence: CollectedConnectedPtyEvidence = {
    tabIds: new Set<string>(),
    paneKeys: new Set<string>(),
    ptyIdByTerminalHandle: new Map<string, string>(),
    terminalHandleByPaneKey: new Map<string, string>(),
    cliCreatedPtyIds: new Set<string>(),
    cliCreatedPaneKeys: new Set<string>()
  }
  // Every live terminal claims both the pane its env exported and the pane it shows in.
  const claimants = new Map<string, Set<string>>()
  const claim = (paneKey: string | null | undefined, ptyId: string) => {
    if (paneKey) {
      claimants.set(paneKey, (claimants.get(paneKey) ?? new Set()).add(ptyId))
    }
  }
  const settled: { ptyId: string; paneKey: string }[] = []
  for (const pty of args.ptysById.values()) {
    if (!pty.connected) {
      continue
    }
    const { tabId, paneKey } = args.paneOf(pty)
    if (tabId) {
      connectedPtyEvidence.tabIds.add(tabId)
    }
    if (paneKey) {
      connectedPtyEvidence.paneKeys.add(paneKey)
    }
    if (pty.cliCreated === true) {
      connectedPtyEvidence.cliCreatedPtyIds.add(pty.ptyId)
    }
    claim(pty.spawnPaneKey, pty.ptyId)
    claim(paneKey, pty.ptyId)
    // Its hook rows are filed under the exported key, so only a terminal still in that pane names them.
    if (paneKey && pty.spawnPaneKey === paneKey) {
      settled.push({ ptyId: pty.ptyId, paneKey })
    }
    for (const terminalHandle of args.getTerminalHandlesForPty(pty.ptyId)) {
      connectedPtyEvidence.ptyIdByTerminalHandle.set(terminalHandle, pty.ptyId)
    }
  }
  // A pane no other live terminal exported or shows; every handle of its one PTY drives the same process.
  for (const { ptyId, paneKey } of settled) {
    if (claimants.get(paneKey)?.size === 1) {
      const handle = args.getTerminalHandlesForPty(ptyId)[0]
      if (handle) {
        connectedPtyEvidence.terminalHandleByPaneKey.set(paneKey, handle)
      }
      if (connectedPtyEvidence.cliCreatedPtyIds.has(ptyId)) {
        connectedPtyEvidence.cliCreatedPaneKeys.add(paneKey)
      }
    }
  }
  return connectedPtyEvidence
}
