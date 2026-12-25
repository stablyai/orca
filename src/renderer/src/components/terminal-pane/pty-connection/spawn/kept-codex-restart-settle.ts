import { settleKeptWindowsCodexRestartPty } from '@/lib/agent-session/accounts/windows-codex-restart-refusal'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import { startDeferredSessionReattach } from '../reattach/deferred-session-reattach-connect'

/** Binds the reattach here so its terminal graph stays in the lazy terminal chunk, off the boot graph. */
export function settleKeptCodexRestartPty(
  session: ConnectPanePtySession,
  keptPtyId: string,
  attemptGeneration: number,
  cleanup: () => void
): string | null {
  return settleKeptWindowsCodexRestartPty(keptPtyId, session, attemptGeneration, cleanup, () =>
    startDeferredSessionReattach(session, keptPtyId)
  )
}
