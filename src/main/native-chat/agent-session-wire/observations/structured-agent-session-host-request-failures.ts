import { StructuredAgentSessionRequestFailures } from './structured-agent-session-request-failures'
import type { HostUsageLimitCut } from '../recovery/structured-agent-session-usage-limit-chain'
import type { UsageLimitDeliveryHooks } from '../recovery/structured-agent-session-usage-limit-switch-hold'
import { readStructuredAgentSessionFailureWordsContext } from '../operations/structured-agent-session-send-preparation'
import type {
  StructuredAgentSessionHostDeps,
  StructuredAgentSessionHostSession
} from '../host/structured-agent-session-host-types'

export function createStructuredAgentSessionHostRequestFailures(
  sessions: Map<string, StructuredAgentSessionHostSession>,
  deps: () => StructuredAgentSessionHostDeps,
  usageLimit?: Pick<UsageLimitDeliveryHooks, 'holdsEnd' | 'park' | 'switching'>,
  readCut?: (id: string) => Promise<HostUsageLimitCut | null>
): StructuredAgentSessionRequestFailures {
  const warn = (error: unknown) =>
    deps().logger.warn('observing ended requests failed', { scope: 'request-outcomes', error })
  return new StructuredAgentSessionRequestFailures({
    sessions,
    onError: warn,
    onFailure: (failure) => {
      const deliver = () => deps().onRequestFailure?.(failure)
      if (failure.kind !== 'turn' || failure.outcome !== 'failure' || !usageLimit?.switching()) {
        deliver()
        return
      }
      // Kept while another saved account may take the turn over; the hold delivers it if none does.
      const { sessionId: id } = failure
      // The journal this failure reads from; once its chat closes, the hold reads it again.
      const journal = sessions.get(id)?.journal
      const readable = () =>
        journal !== undefined && sessions.get(id)?.journal === journal && !journal.isClosed
      void (readCut?.(id) ?? Promise.resolve(null))
        .catch(() => null)
        .then((cut) => {
          const held = cut?.turnItemId === failure.id && usageLimit.holdsEnd(id, cut)
          if (!held || !usageLimit.park(id, failure.id, () => readable() && (deliver(), true))) {
            deliver()
          }
        })
        .catch(warn)
    },
    onIdleDeath: (death) => deps().onIdleProviderDeath?.(death),
    capturePendingOutput: (input) => deps().adapter.capturePendingOutput?.(input),
    wordsContext: (sessionId) =>
      readStructuredAgentSessionFailureWordsContext(
        deps().store.getRecord(sessionId),
        sessions.get(sessionId)?.journal
      )
  })
}
