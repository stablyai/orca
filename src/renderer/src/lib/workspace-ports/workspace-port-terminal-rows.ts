import type { WorkspacePort } from '../../../../shared/workspace/ports/workspace-ports'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { TerminalPaneRevealTarget } from '../../../../shared/workspace-layout/terminal-surfaces/terminal-pane-reveal'
import {
  resolveTerminalTabIdForPtyId,
  type TerminalTabPtyOwnershipState
} from '@/lib/workspace/tabs/terminal-tab-for-pty-id'

export type TerminalLaunchedPort = WorkspacePort & {
  kind: 'workspace'
  advertisedUrl: string
  advertisedPtyId: string
}

function isTerminalLaunchedPort(port: WorkspacePort): port is TerminalLaunchedPort {
  return (
    port.kind === 'workspace' &&
    port.advertisedUrl !== undefined &&
    port.advertisedPtyId !== undefined
  )
}

/** Ports a workspace terminal announced by printing their URL, one per port number, lowest first.
 *  Why printed URLs only: they are the servers the user started (Metro, Vite); helper listeners such as agent CLIs never print theirs. */
export function getTerminalLaunchedPorts(
  ports: readonly WorkspacePort[]
): readonly TerminalLaunchedPort[] {
  const byPort = new Map<number, TerminalLaunchedPort>()
  for (const port of ports) {
    // An IPv4 and an IPv6 listener on one port are one server.
    if (isTerminalLaunchedPort(port) && !byPort.has(port.port)) {
      byPort.set(port.port, port)
    }
  }
  return [...byPort.values()].sort((a, b) => a.port - b.port)
}

/** The terminal pane that printed a port's URL, or null once that terminal is gone or ambiguous. */
export function resolvePortTerminalTarget(
  state: TerminalTabPtyOwnershipState,
  worktreeId: string,
  ptyId: string,
  executionHostId: ExecutionHostId | null
): TerminalPaneRevealTarget | null {
  const tabId = resolveTerminalTabIdForPtyId(state, worktreeId, ptyId)
  if (tabId === null) {
    return null
  }
  const ptyIdsByLeafId = state.terminalLayoutsByTabId[tabId]?.ptyIdsByLeafId ?? {}
  const leafId = Object.keys(ptyIdsByLeafId).find((leaf) => ptyIdsByLeafId[leaf] === ptyId) ?? null
  return { worktreeId, tabId, leafId, executionHostId }
}
