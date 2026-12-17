import { botResultsDisplay } from '../../../../../../shared/automation-bot-target'
import type { AgentJournalRenderItem } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'

// A paired desktop may predate owner delivery, even when it reads current turn items.
export function pairedAutomationCard(item: AgentJournalRenderItem): AgentJournalRenderItem {
  const { body } = item
  return body.kind === 'automation-saved' && body.resultsTo === 'owner'
    ? { ...item, body: { ...body, resultsTo: botResultsDisplay(body.resultsTo) } }
    : item
}
