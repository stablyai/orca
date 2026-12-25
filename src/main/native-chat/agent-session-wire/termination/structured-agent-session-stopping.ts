// Derive Stopping from the Stop event and settlement; clear it when the bound turn ends.
// A settled no-op binds no turn, so later work cannot inherit Stopping.

import type { StructuredAgentSessionCurrentWork } from '../observations/structured-agent-session-current-work'
import type { SqlAgentSessionJournal as AgentSessionJournal } from '../../agent-session-journal/store/journal-sql-store'
import type { JournalStopFailedOn } from '../../agent-session-journal/queued-messages/queued-message-pause-marks'

/** Display-only failed Stop binding: current turn, or the first opening after this position. */
export function structuredAgentSessionFailedStopMark(
  work: Pick<StructuredAgentSessionCurrentWork, 'activeTurnId'>,
  journal: Pick<AgentSessionJournal, 'cursor'>
): JournalStopFailedOn {
  const live = work.activeTurnId()
  return live !== null ? { turnId: live } : { openedAfter: journal.cursor().sequence }
}
