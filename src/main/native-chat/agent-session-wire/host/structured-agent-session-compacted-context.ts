import type { AgentSessionRecordStore } from '../../../runtime/agent-session/records/agent-session-record-store'
import type { StructuredAgentSessionHostDeps } from './structured-agent-session-host-types'

/** A compaction may have summarized away what turns told the agent, so later ones tell it again. */
export async function noteStructuredAgentSessionCompacted(
  deps: Pick<StructuredAgentSessionHostDeps, 'logger' | 'turnContext'> & {
    store?: Partial<Pick<AgentSessionRecordStore, 'getRecord' | 'updateRecord'>>
  },
  sessionId: string,
  fence: number
): Promise<void> {
  deps.turnContext?.compacted?.(sessionId, deps.store?.getRecord?.(sessionId)?.botContextKeys)
  try {
    await deps.store?.updateRecord?.(sessionId, { kind: 'clear-bot-context-keys', fence })
  } catch (error) {
    deps.logger.warn('failed to clear bot context keys after compaction', {
      scope: 'compaction-clear',
      sessionId,
      error
    })
  }
}
