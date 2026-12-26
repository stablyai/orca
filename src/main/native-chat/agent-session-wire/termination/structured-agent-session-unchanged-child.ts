import type { AgentSessionJournal } from '../../agent-session-journal/store/journal-store'
import { sameJournalCursor } from '../../agent-session-journal/replay/journal-cursor'
import type { StructuredAgentSessionHostSession } from '../host/structured-agent-session-host-types'

type ChildReading = Pick<StructuredAgentSessionHostSession, 'child' | 'operationalRevision'> & {
  journal: Pick<AgentSessionJournal, 'cursor' | 'physicalCursor'>
}

/** True while nothing was written and the generation and child stayed as they were at the call. */
export function unchangedStructuredAgentSessionChild(
  session: ChildReading,
  child: NonNullable<ChildReading['child']>
): () => boolean {
  const { journal } = session
  const cursor = journal.cursor()
  const physical = journal.physicalCursor()
  const revision = session.operationalRevision
  return () =>
    session.child === child &&
    !child.close &&
    sameJournalCursor(cursor, journal.cursor()) &&
    sameJournalCursor(physical, journal.physicalCursor()) &&
    revision === session.operationalRevision
}
