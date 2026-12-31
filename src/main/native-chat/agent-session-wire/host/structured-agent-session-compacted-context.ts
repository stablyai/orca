import { agentSessionInstructionsContext } from '../../../runtime/agent-session/records/agent-session-instructions-receipt'
import type { AgentSessionRecordStore } from '../../../runtime/agent-session/records/agent-session-record-store'
import type { StructuredAgentSessionHostDeps } from './structured-agent-session-host-types'

/** A compaction may have summarized away what turns told the agent, so later ones tell it again. */
export async function noteStructuredAgentSessionCompacted(
  deps: Pick<StructuredAgentSessionHostDeps, 'logger' | 'turnContext'> & {
    store?: Partial<Pick<AgentSessionRecordStore, 'getRecord' | 'updateRecord'>>
  },
  sessionId: string,
  fence: number,
  source?: 'live'
): Promise<void> {
  const record = deps.store?.getRecord?.(sessionId)
  deps.turnContext?.compacted?.(
    sessionId,
    record?.botContextKeys,
    source === 'live' && record?.lease.runtimeFence === fence
      ? agentSessionInstructionsContext(record)
      : undefined
  )
  try {
    await deps.store?.updateRecord?.(sessionId, { kind: 'context-compacted', fence })
  } catch (error) {
    deps.logger.warn('failed to update the context receipt after compaction', {
      scope: 'compaction-clear',
      sessionId,
      error
    })
  }
}
