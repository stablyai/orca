// Bind panes before registration so main can resolve them immediately; unbound registration throws in tests/dev and ships without a pane.

import { parseExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { tablessPaneOf } from '../../../../shared/terminal/pty/lifecycle/pty-session-id-format'
import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'

export function assertPaneBoundAtRegistration(
  ptyId: string,
  claimedPaneKey: string,
  boundPaneKey: string | null
): void {
  if (import.meta.env.MODE !== 'test' && import.meta.env.MODE !== 'development') {
    return
  }
  if (boundPaneKey !== null || tablessPaneOf(ptyId)) {
    return
  }
  const message = `pane_unbound_at_registration: ${ptyId} registered for ${claimedPaneKey} before main's layout bound it`
  if (import.meta.env.MODE === 'test') {
    throw new Error(message)
  }
  console.error(`[layout] ${message}`)
}

/** A paired server's workspace: main's index leaves it out, as that server owns its layout. */
export function isRuntimeHostedWorkspace(hostId: WorkspaceSessionPartitionId | null): boolean {
  return hostId !== null && parseExecutionHostId(hostId)?.kind === 'runtime'
}
