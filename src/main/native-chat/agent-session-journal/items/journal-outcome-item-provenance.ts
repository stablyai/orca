import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { JournalOutcome } from '../outcomes/journal-outcome-codec'

export type JournalOutcomeItemSource = Readonly<{
  generation: number
  sequence: number
  key: string
  format: number
  bytes: number
}>

export type JournalOutcomeItemAdmission = (
  item: AgentJournalRenderItem,
  record: JournalOutcome,
  generation: number
) => AgentJournalRenderItem
