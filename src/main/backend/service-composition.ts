import type { AgentSessionResumeTrigger } from '#shared/agent-session/lifecycle/resume/agent-session-resume-marker'
import { startOrcadEventLoopWatchdog } from '../orcad/diagnostics/orcad-event-loop-watchdog'

export type BackendServiceCleanup = (state: {
  failed: boolean
  reason?: AgentSessionResumeTrigger
}) => void | Promise<void>

/** A service keeps its ownership fence until all accepted work and writers have retired. */
export class BackendServiceLifetime {
  private readonly cleanups: BackendServiceCleanup[] = []
  private stopping?: Promise<void>

  constructor(private readonly release: () => void = () => {}) {}

  add(cleanup: BackendServiceCleanup): void {
    if (this.stopping) {
      throw new Error('backend_service_lifetime_stopping')
    }
    this.cleanups.push(cleanup)
  }

  stop(reason: AgentSessionResumeTrigger = 'quit'): Promise<void> {
    this.stopping ??= Promise.resolve().then(async () => {
      const errors: unknown[] = []
      for (const cleanup of this.cleanups.splice(0).toReversed()) {
        try {
          await cleanup({ failed: errors.length > 0, reason })
        } catch (error) {
          errors.push(error)
        }
      }
      if (errors.length === 1) {
        throw errors[0]
      }
      if (errors.length > 1) {
        throw new AggregateError(errors, 'backend_service_cleanup_failed')
      }
      this.release()
    })
    return this.stopping
  }
}

/** Both hosts enter service activation here without importing an inactive service set. */
export async function activateBackendServices<T>(options: {
  supervised: boolean
  watchdog?: boolean
  registerCleanup: (cleanup: BackendServiceCleanup) => void
  activate: (
    registerCleanup: (cleanup: BackendServiceCleanup) => void,
    startProbe: (userDataPath: string) => Promise<void>
  ) => Promise<T>
}): Promise<T> {
  const watchdog =
    options.watchdog === false
      ? null
      : startOrcadEventLoopWatchdog({ supervised: options.supervised })
  if (watchdog) {
    options.registerCleanup(watchdog.stop)
  }
  return options.activate(options.registerCleanup, async (userDataPath) => {
    if (watchdog) {
      const { startEventLoopDelayProbe } = await import('../diagnostics/event-loop-delay-probe')
      startEventLoopDelayProbe(watchdog, userDataPath)
    }
  })
}
