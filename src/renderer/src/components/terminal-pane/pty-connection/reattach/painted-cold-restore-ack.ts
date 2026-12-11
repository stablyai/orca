import { isRemoteRuntimePtyId } from '../../../../../../shared/remote-runtime/remote-runtime-pty-id'
import type { ReattachPayloadSession } from './reattach-payload-session'

/** The view painted `ptyId`'s cold restore; the terminal service may drop its copy. */
export function ackPaintedColdRestore(session: ReattachPayloadSession, ptyId: string): void {
  if (isRemoteRuntimePtyId(ptyId)) {
    return
  }
  // Switch point: main releases the copy only for the pane's current terminal.
  window.api.pty.ackColdRestore(ptyId, {
    worktreeId: session.deps.worktreeId,
    tabId: session.deps.tabId,
    leafId: session.pane.leafId
  })
}
