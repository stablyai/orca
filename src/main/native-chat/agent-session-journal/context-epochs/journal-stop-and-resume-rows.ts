// Additive tombstone fields keep Stop/Resume/reopen marks compatible with older row-kind readers.

import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'

// Reserve IDs that no real item uses.
export const JOURNAL_STOP_EVENT_ITEM_ID = agentJournalItemKey({
  provider: 'orca',
  clientMessageId: 'stop-event'
})
