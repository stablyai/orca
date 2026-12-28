import type { SqlAgentSessionJournal as AgentSessionJournal } from '../../agent-session-journal/store/journal-sql-store'
import type {
  StructuredAgentSessionHostDeps,
  StructuredAgentSessionHostSession
} from '../host/structured-agent-session-host-types'
import { hostStructuredAgentSessionCurrentWork } from '../observations/structured-agent-session-host-current-work'
import { structuredAgentSessionCommandRunning } from '../operations/structured-agent-session-command-turn'
import type { StructuredAgentSessionDeliveryLoop } from './structured-agent-session-delivery-loop'
import type { StructuredAgentSessionDeliveryOrder } from './structured-agent-session-delivery-order'
import { selectableStructuredSubmission } from './structured-agent-session-input-selection'

export function createHostDeliveryAfterCommit(input: {
  deps: StructuredAgentSessionHostDeps
  sessions: ReadonlyMap<string, StructuredAgentSessionHostSession>
  serialize: <T>(sessionId: string, task: () => Promise<T>) => Promise<T>
  deliveryOrder: StructuredAgentSessionDeliveryOrder
  loop: Pick<StructuredAgentSessionDeliveryLoop, 'isDisposed' | 'wake'>
}) {
  const pending = new Map<string, { queued: boolean }>()
  const afterCommit = (sessionId: string, journal: AgentSessionJournal): void => {
    const retired = () => input.loop.isDisposed || journal.isClosed
    if (retired() || pending.get(sessionId)?.queued) {
      return
    }
    const wake = { queued: true }
    pending.set(sessionId, wake)
    void input
      .serialize(sessionId, async () => {
        wake.queued = false
        if (retired()) {
          return
        }
        await input.deliveryOrder.reconcile(sessionId, journal)
        if (retired()) {
          return
        }
        const work = await hostStructuredAgentSessionCurrentWork(
          { store: input.deps.store, sessions: input.sessions },
          sessionId
        )
        if (
          !retired() &&
          work &&
          !structuredAgentSessionCommandRunning(work) &&
          (await selectableStructuredSubmission(journal, work))
        ) {
          void input.loop.wake(sessionId)
        }
      })
      .catch((error: unknown) => {
        input.deps.logger.warn('waking the delivery loop after a commit failed', {
          scope: 'delivery-wake',
          sessionId,
          error
        })
      })
      .finally(() => {
        // Another commit can queue a successor during reconciliation.
        if (pending.get(sessionId) === wake) {
          pending.delete(sessionId)
        }
      })
  }
  return { afterCommit, hasPendingWake: (id: string) => pending.has(id) }
}
