import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { createDeletedAutomationLaunchSkip } from '../../../agent-session/lifecycle/deleted-automation-launch-skip'
import { structuredAgentSessionLaunchContinuationDeps } from '../../../agent-session/lifecycle/structured-agent-session-launch-continuation'
import { loadOrchestrationDbClass } from '../../db/orchestration-db-class'
import type { WorkerRecoveryDeps } from '../worker-recovery-contract'

/** Continues the chats a restart cut, after startup restoration, whichever path ran it, and off the
 *  startup path. A failed restoration only lets waiters go on, so a retry that reconciles leases
 *  still continues. */
export function continueChatsAfterRestoration(
  { host, chats, orchestration }: Pick<WorkerRecoveryDeps, 'host' | 'chats' | 'orchestration'>,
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
      const sessionHost = getStructuredAgentSessionHost()
      const skipAutomatic = sessionHost
        ? createDeletedAutomationLaunchSkip({
            store: sessionHost.deps.store,
            readers: sessionHost.deps.journalDatabase.readers,
            getOrchestrationDb: async () => {
              if (!orchestration.openedDb && orchestration.orchestrationDatabase.fileExists()) {
                await loadOrchestrationDbClass()
              }
              return orchestration.getExistingOrchestrationDbForReceipts()
            },
            listAutomations: () => host.store?.listAutomations?.()
          })
        : undefined
      const continuation = structuredAgentSessionLaunchContinuationDeps(
        sessionHost,
        () => host.store?.getSettings?.()?.nativeChatResumeWorkOnRestart === true,
        skipAutomatic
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
