import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { PaneSessionBase } from '../pane-session-field-groups'
import type { PendingStartupCommand } from '../startup/fresh-spawn-types'
import type { PaneOwnerRetryOutcome, PtyTransport } from '../../pty-transport/pty-transport-types'
import { findDataAccountRefusal } from '#shared/agent-launch/environment/managed-data-account-resume'
import { skipPaneResumeOwnedElsewhere } from '../startup/pane-resume-owned-elsewhere'

/** Main kept the pane's saved session and started nothing: only a retry of that start recovers it. */
export function isPaneOwnerRefusal(message: string): boolean {
  return (
    message.includes('terminal_pane_owner_changed') ||
    message.includes('terminal_pane_owner_unverified') ||
    findDataAccountRefusal(message) !== null
  )
}

/** Local refusals always arm a retry, some only after the error is drawn; a paired one arms it at once or never. */
export function offersPaneOwnerRetry(
  transport: Pick<PtyTransport, 'getRuntimeEnvironmentId' | 'retryPaneOwner'> | undefined
): boolean {
  return (
    transport !== undefined &&
    (!transport.getRuntimeEnvironmentId?.() || transport.retryPaneOwner !== undefined)
  )
}

type PaneOwnerRecoverySession = PaneSessionBase &
  Pick<ConnectPanePtySession, 'runtimeEnvironmentId' | 'transportStreamGeneration' | 'paneStartup'>

/** `retry` resolves true once the pane reopened. Only a refusal by main arms the next one, so that reads as held. */
export function armPaneOwnerRetry(
  session: PaneOwnerRecoverySession,
  generation: number,
  retry: () => Promise<PaneOwnerRetryOutcome>,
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
    return retry().then((outcome) =>
      outcome === false && session.transport.retryPaneOwner !== retryPaneOwner ? 'held' : outcome
    )
  }
  session.transport.retryPaneOwner = retryPaneOwner
  session.transport.retryRecovery = () => retryPaneOwner() !== null
}
