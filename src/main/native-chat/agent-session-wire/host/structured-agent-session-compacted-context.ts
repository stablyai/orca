import type { AgentSessionRecordStore } from '../../../runtime/agent-session/records/agent-session-record-store'
import type { StructuredAgentSessionHostDeps } from './structured-agent-session-host-types'

/** A compaction may have summarized away what turns told the agent, so later ones tell it again. */
export async function noteStructuredAgentSessionCompacted(
  deps: Pick<StructuredAgentSessionHostDeps, 'logger' | 'turnContext'> & {
    store?: Partial<Pick<AgentSessionRecordStore, 'getRecord' | 'updateRecord'>>
  },
  sessionId: string,
  fence: number,
  by: 'agent' | 'history' = 'history'
): Promise<void> {
  const byAgent = by === 'agent'
  const record = deps.store?.getRecord?.(sessionId)
  if (record && record.lease.runtimeFence !== fence) {
    return
  }
  deps.turnContext?.compacted?.(
    sessionId,
    record?.botContextKeys,
    byAgent ? record?.openedHomeKeys : undefined
  )
  try {
    await deps.store?.updateRecord?.(sessionId, { kind: 'context-compacted', fence, byAgent })
  } catch (error) {
    deps.logger.warn('failed to update the context receipt after compaction', {
      scope: 'compaction-clear',
      sessionId,
      error
    })
  }
}
