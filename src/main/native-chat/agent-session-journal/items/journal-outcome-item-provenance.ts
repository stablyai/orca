import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { JournalOutcome } from '../outcomes/journal-outcome-codec'

export type JournalOutcomeItemAdmission = (
  item: AgentJournalRenderItem,
  record: JournalOutcome,
  generation: number
) => AgentJournalRenderItem
