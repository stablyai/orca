import { sameJournalCursor } from '../../agent-session-journal/replay/journal-cursor'
import { structuredAgentSessionChildHasOpenWork } from '../termination/structured-agent-session-idle-sweep'
import type { StructuredAgentSessionHostSession } from '../host/structured-agent-session-host-types'
import type { StructuredAgentSessionStopEnding } from '../termination/structured-agent-session-host-stop-event'
import type { retainedStructuredAgentSessionWork } from './structured-agent-session-outgrown-retirement'

/** A denied send cannot cut work already accepted by this particular child. */
export function createAgentAccessRetirement(
  input: {
    sessions: ReadonlyMap<string, StructuredAgentSessionHostSession>
    stopAgent: (id: string, ending: StructuredAgentSessionStopEnding) => Promise<void>
  },
  retainedWork: (id: string) => ReturnType<typeof retainedStructuredAgentSessionWork>
) {
  const pending = new WeakMap<
    StructuredAgentSessionHostSession,
    NonNullable<StructuredAgentSessionHostSession['child']>
  >()
  const settle = async (id: string): Promise<void> => {
    const session = input.sessions.get(id)
    const child = session && pending.get(session)
    if (!session || !child) {
      return
    }
    if (session.child !== child || child.close) {
      pending.delete(session)
      return
    }
    const cursor = session.journal.cursor()
    const physical = session.journal.physicalCursor()
    const revision = session.operationalRevision
    const reads = retainedWork(id)
    const work = await reads.currentWork()
    if (!work || structuredAgentSessionChildHasOpenWork(reads, work)) {
      return
    }
    await input.stopAgent(id, {
      cause: 'evict',
      resting: true,
      onlyIf: () =>
        session.child === child &&
        !child.close &&
        session.operationalRevision === revision &&
        sameJournalCursor(cursor, session.journal.cursor()) &&
        sameJournalCursor(physical, session.journal.physicalCursor()) &&
        !structuredAgentSessionChildHasOpenWork(reads, work)
    })
    if (session.child !== child || child.close) {
      pending.delete(session)
    }
  }
  return {
    settle,
    retire: async (id: string): Promise<void> => {
      const session = input.sessions.get(id)
      if (session?.child) {
        pending.set(session, session.child)
      }
      await settle(id)
    }
  }
}
