import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { PaneSessionBase } from '../pane-session-field-groups'
import type { PendingStartupCommand } from '../startup/fresh-spawn-types'
import type { PaneOwnerRetryOutcome } from '../../pty-transport/pty-transport-types'
import { skipPaneResumeOwnedElsewhere } from '../startup/pane-resume-owned-elsewhere'

export function isPaneOwnerRefusal(message: string): boolean {
  return (
    message.includes('terminal_pane_owner_changed') ||
    message.includes('terminal_pane_owner_unverified')
  )
}

type PaneOwnerRecoverySession = PaneSessionBase &
  Pick<ConnectPanePtySession, 'runtimeEnvironmentId' | 'transportStreamGeneration' | 'paneStartup'>

/** `retry` resolves true once the pane reopened, false when it was held again. */
export function armPaneOwnerRetry(
  session: PaneOwnerRecoverySession,
  generation: number,
  retry: () => Promise<boolean>,
  startupOverride?: PendingStartupCommand | null
): void {
  if (session.runtimeEnvironmentId) {
    return
  }
  console.warn(
    `[proof] renderer: retry armed generation=${generation} current=${session.transportStreamGeneration}`
  )
  const retryPaneOwner = (): Promise<PaneOwnerRetryOutcome> | null => {
    console.warn(
      `[proof] renderer: retry clicked disposed=${session.disposed} generation=${generation} current=${session.transportStreamGeneration} sameTransport=${session.deps.paneTransportsRef.current.get(session.pane.id) === session.transport}`
    )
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
    return retry().then(
      (result) => {
        console.warn(`[proof] renderer: retry result=${String(result)}`)
        return result
      },
      (error: unknown) => {
        console.warn(`[proof] renderer: retry threw ${String(error)}`)
        throw error
      }
    )
  }
  session.transport.retryPaneOwner = retryPaneOwner
  session.transport.retryRecovery = () => retryPaneOwner() !== null
}
