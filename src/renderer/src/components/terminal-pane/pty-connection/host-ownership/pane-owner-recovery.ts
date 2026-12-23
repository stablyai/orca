import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { PendingStartupCommand } from '../startup/fresh-spawn-types'
import type { PaneOwnerRetryOutcome } from '../../pty-transport/pty-transport-types'
import { skipPaneResumeOwnedElsewhere } from '../startup/pane-resume-owned-elsewhere'
import { codexSessionResumeOwnershipFromError } from '../../../../../../shared/agent-session/lifecycle/codex-session-resume-ownership'

export function isPaneOwnerRefusal(message: string): boolean {
  return (
    message.includes('terminal_pane_owner_changed') ||
    message.includes('terminal_pane_owner_unverified') ||
    codexSessionResumeOwnershipFromError(message) !== null
  )
}

/** `retry` resolves true once the pane reopened, false when it was held again. */
export function armPaneOwnerRetry(
  session: ConnectPanePtySession,
  generation: number,
  retry: () => Promise<boolean>,
  startupOverride?: PendingStartupCommand | null
): void {
  if (session.runtimeEnvironmentId) {
    return
  }
  const retryPaneOwner = (): Promise<PaneOwnerRetryOutcome> | null => {
    if (
      session.disposed ||
      generation !== session.transportStreamGeneration ||
      session.deps.paneTransportsRef.current.get(session.pane.id) !== session.transport
    ) {
      return null
    }
    // The pane stays held: resuming here would run the same agent session twice.
    if (skipPaneResumeOwnedElsewhere(session, startupOverride)) {
      return Promise.resolve('running-elsewhere')
    }
    return retry()
  }
  session.transport.retryPaneOwner = retryPaneOwner
  session.transport.retryRecovery = () => retryPaneOwner() !== null
}
