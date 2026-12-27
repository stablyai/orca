import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { StructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
// Late dispatch settlements run outside their request, so report failures through the logger.

type DispatchFollowUpHost = {
  mutations: Pick<StructuredAgentSessionHost['mutations'], 'settleLateDispatch'>
}

export function createStructuredAgentSessionDispatchFollowUps(input: {
  /** Null until the host is built: the adapters that call these are built first. */
  host: () => DispatchFollowUpHost | null
  logger: StructuredAgentSessionLogger
}): {
  onDispatchSettledLate: (
    settlement: Parameters<StructuredAgentSessionHost['mutations']['settleLateDispatch']>[0]
  ) => void | Promise<void>
} {
  const { logger } = input
  return {
    onDispatchSettledLate: (settlement) => {
      return input
        .host()
        ?.mutations.settleLateDispatch(settlement)
        .catch((error: unknown) =>
          logger.warn('settling a dispatch the provider answered late failed', {
            scope: 'late-settlement',
            sessionId: settlement.sessionId,
            error
          })
        )
    }
  }
}
