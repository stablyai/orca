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
  const settle = async (id: string, retry = true): Promise<void> => {
    const session = input.sessions.get(id)
    const child = session && pending.get(session)
    if (!session || !child) {
      return
    }
    if (session.child !== child) {
      pending.delete(session)
      return
    }
    if (child.close) {
      // A failed close must be joined again, without the idle-only gate that skips closing children.
      await input.stopAgent(id, { cause: 'evict', resting: true })
      pending.delete(session)
      return
    }
    const cursor = session.journal.cursor()
    const physical = session.journal.physicalCursor()
    const revision = session.operationalRevision
    const reads = retainedWork(id)
    const work = await reads.currentWork()
    if (
      input.sessions.get(id) !== session ||
      session.child !== child ||
      !work ||
      structuredAgentSessionChildHasOpenWork(reads, work)
    ) {
      return
    }
    try {
      await input.stopAgent(id, {
        cause: 'evict',
        resting: true,
        onlyIf: () =>
          input.sessions.get(id) === session &&
          session.child === child &&
          !child.close &&
          session.operationalRevision === revision &&
          sameJournalCursor(cursor, session.journal.cursor()) &&
          sameJournalCursor(physical, session.journal.physicalCursor()) &&
          !structuredAgentSessionChildHasOpenWork(reads, work)
      })
    } catch (error) {
      // The turn's final commit can be the last event. Recheck once before waiting for more.
      if (!retry || input.sessions.get(id) !== session || session.child !== child) {
        throw error
      }
      return settle(id, false)
    }
    if (session.child !== child) {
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
