import { needsResumeCommand } from '../../../../../../shared/terminal/pty/lifecycle/pane-attach-only-view'
import { errorMessage } from '../../../../../../shared/errors/error-message'
import type { PtyTransport } from '../../pty-transport/pty-transport-types'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
type Pane = Pick<
  ConnectPanePtySession,
  'transport' | 'pendingStartupCommand' | 'paneStartup' | 'disposed' | 'transportStreamGeneration'
>

// Transfer the only copy waiting for paste to the host, only on its pre-spawn refusal.
export function connectFresh(session: Pane, options: Parameters<PtyTransport['connect']>[0]) {
  const pending = session.pendingStartupCommand
  if (
    !pending ||
    options.command ||
    !(options.resumeProviderSession ?? session.paneStartup?.resumeProviderSession) ||
    (options.launchAgent ?? session.paneStartup?.launchAgent) !== 'claude'
  ) {
    return session.transport.connect(options)
  }
  const generation = session.transportStreamGeneration
  let required = false
  const callbacks = {
    ...options.callbacks,
    onError(message: string, errors?: string[]) {
      if (needsResumeCommand(message)) {
        required = true
      } else {
        options.callbacks.onError?.(message, errors)
      }
    }
  }
  return Promise.resolve(session.transport.connect({ ...options, callbacks }))
    .catch((error: unknown) => {
      if (!needsResumeCommand(errorMessage(error))) {
        throw error
      }
      required = true
    })
    .then((result) => {
      if (
        result ||
        !required ||
        session.disposed ||
        generation !== session.transportStreamGeneration ||
        pending !== session.pendingStartupCommand ||
        pending.resumeSource?.cancelled ||
        pending.isCurrent?.() === false ||
        options.shouldContinue?.() === false
      ) {
        return result
      }
      session.pendingStartupCommand = null
      return session.transport.connect({
        ...options,
        command: pending.command,
        commandDelivery: 'provider'
      })
    })
}

export function retryResumeSource(
  session: Pick<
    ConnectPanePtySession,
    'paneStartup' | 'buildColdRestoreAgentResumeStartup' | 'reportError' | 'settlePaneAttachAttempt'
  >,
  message: string
) {
  const pane = session.paneStartup
  if (
    pane?.delivery === 'terminal-paste' &&
    pane.launchAgent === 'claude' &&
    pane.resumeProviderSession &&
    pane.command &&
    !pane.resumeSource?.cancelled
  ) {
    return 'paste' as const
  }
  const startup = session.buildColdRestoreAgentResumeStartup()
  if (startup?.agent === 'claude' && startup.command && !startup.resumeSource?.cancelled) {
    return startup
  }
  session.reportError(message)
  session.settlePaneAttachAttempt('failed')
  return null
}
