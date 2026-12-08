import type { AgentJournalCursor } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { ProviderReadOutcome } from '../../../../shared/agent-session/view/agent-session-attention'
import { isNativeLocalLocation } from '../../../../shared/execution-host/execution-host'
import type {
  StructuredAgentSessionHostDeps,
  StructuredAgentSessionHostSession
} from './structured-agent-session-host-types'

type ProviderTurnReadContext = {
  deps: StructuredAgentSessionHostDeps
  sessions: ReadonlyMap<string, StructuredAgentSessionHostSession>
}

export function createStructuredProviderTurnRead(context: () => ProviderTurnReadContext) {
  return async (
    sessionId: string,
    observedCursor: AgentJournalCursor,
    observedTurnId: string
  ): Promise<ProviderReadOutcome> => {
    const { deps, sessions } = context()
    const record = deps.store.getRecord(sessionId)
    const journal = sessions.get(sessionId)?.journal
    const adapter = deps.agents.registration('codex')?.adapter
    if (!record || !journal) {
      return 'retry'
    }
    if (
      record.provider !== 'codex' ||
      !isNativeLocalLocation(record.location) ||
      !adapter?.acknowledgeProviderTurn
    ) {
      return 'skipped'
    }
    try {
      const covered = await journal.readInOrder(async (reads) => {
        const cursor = await reads.cursor()
        const turn = await reads.newestTurn()
        return (
          cursor.epoch === observedCursor.epoch &&
          observedCursor.sequence <= cursor.sequence &&
          (turn?.state === 'completed' || turn?.state === 'interrupted') &&
          (turn.providerTurnId ?? turn.turnId) === observedTurnId
        )
      })
      const current = deps.store.getRecord(sessionId)
      if (
        covered &&
        current?.lease.runtimeFence === record.lease.runtimeFence &&
        current.lease.provenHandleLinkId === record.lease.provenHandleLinkId
      ) {
        return await adapter.acknowledgeProviderTurn(current, observedTurnId)
      }
    } catch (error) {
      deps.logger.warn('acknowledging the viewed Codex turn failed', {
        scope: 'provider-session-read',
        sessionId,
        error
      })
    }
    return 'retry'
  }
}
