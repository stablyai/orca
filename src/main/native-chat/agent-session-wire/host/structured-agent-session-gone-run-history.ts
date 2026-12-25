import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionConversationView } from '../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import type { AgentSessionJournal } from '../../agent-session-journal/store/journal-store'
import { isPermanentJournalFailure } from '../recovery/structured-agent-session-recovery-retry'
import { noteStructuredAgentSessionCompacted } from './structured-agent-session-compacted-context'
import type { StructuredAgentSessionConversationOpenDeps } from './structured-agent-session-conversation-open'

/** A turn the gone run left running may have finished in the agent's own history; read that first. */
export async function catchUpGoneRun(
  deps: Pick<StructuredAgentSessionConversationOpenDeps, 'logger' | 'agents' | 'turnContext'> &
    Partial<Pick<StructuredAgentSessionConversationOpenDeps, 'store'>>,
  record: AgentSessionConversationView,
  journal: AgentSessionJournal,
  assertCurrent?: () => void,
  runningItem?: AgentJournalRenderItem
): Promise<boolean> {
  const { currentFence: fence } = record
  const adapter = deps.agents?.registration(record.provider)?.adapter
  if (!adapter?.catchUpGoneRun) {
    return false
  }
  try {
    const input = {
      record,
      journal,
      runningItem,
      logger: deps.logger,
      assertCurrent,
      onCompacted: () => noteStructuredAgentSessionCompacted(deps, record.sessionId, fence)
    }
    return (await adapter.catchUpGoneRun(input)) === 'incomplete'
  } catch (error) {
    assertCurrent?.()
    if (assertCurrent && isPermanentJournalFailure(error)) {
      throw error
    }
    // Settlement goes on as it would without the history.
    const fields = { scope: 'open-gone-run-history', sessionId: record.sessionId, error }
    deps.logger.warn("reading a gone agent's history on open failed", fields)
    return true
  }
}
