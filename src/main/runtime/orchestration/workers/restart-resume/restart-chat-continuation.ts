import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { structuredAgentSessionLaunchContinuationDeps } from '../../../agent-session/lifecycle/structured-agent-session-launch-continuation'
import type { WorkerRecoveryDeps } from '../worker-recovery-contract'
import { resumesWorkOnRestart } from '#shared/settings/new-work-pause'

/** Continues the chats a restart cut, after startup restoration, whichever path ran it, and off the
 *  startup path. A failed restoration only lets waiters go on, so a retry that reconciles leases
 *  still continues. */
export function continueChatsAfterRestoration(
  { host, chats }: Pick<WorkerRecoveryDeps, 'host' | 'chats'>,
  restoration: Promise<void>
): Promise<void> {
  const launch = chats.structuredAgentSessionLaunchContinuation
  const showTabs = <T>(
    recovered: Promise<T>,
    sessionIdsOf: (value: T) => Iterable<string>,
    label: string
  ): void => {
    void recovered
      .then((value) => {
        const sessionIds = [...sessionIdsOf(value)]
        if (sessionIds.length > 0) {
          chats.projectVisibleStructuredAgentSessionTabs(sessionIds)
        }
      })
      .catch((error: unknown) => {
        console.warn(`[agent-session] projecting ${label} restart chats failed`, error)
      })
  }
  return restoration.then(
    () => {
      const continuation = structuredAgentSessionLaunchContinuationDeps(
        getStructuredAgentSessionHost(),
        () => resumesWorkOnRestart(host.store?.getSettings?.())
      )
      launch.start(continuation)
      if (!continuation) {
        return
      }
      showTabs(launch.taken, (rows) => rows.map((row) => row.sessionId), 'reserved')
      showTabs(
        launch.continued,
        ({ continued, answer }) =>
          new Set([
            ...continued,
            ...(answer?.resumed.flatMap((row) =>
              row.outcome === 'resumed' ? [row.sessionId] : []
            ) ?? [])
          ]),
        'continued'
      )
    },
    (error: unknown) => {
      launch.start(undefined, { retryable: true })
      throw error
    }
  )
}
