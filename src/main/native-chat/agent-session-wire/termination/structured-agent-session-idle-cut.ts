// The idle sweep's stop of a quiet running child, guarded against anything that happened since the
// sweep last read it: the provider's idle answer is asked outside serialization, so a send, a new
// journal row or new child work can land between that read and the stop.

import { sameJournalCursor } from '../../agent-session-journal/replay/journal-cursor'
import type { StructuredAgentSessionHostSession } from '../host/structured-agent-session-host-types'

type RunningChild = NonNullable<StructuredAgentSessionHostSession['child']>

/** What a cut requires to be unchanged, taken before the serialized section's first await. */
export type StructuredAgentSessionIdleCutSnapshot = {
  session: StructuredAgentSessionHostSession
  child: RunningChild
  cursor: ReturnType<StructuredAgentSessionHostSession['journal']['cursor']>
  physical: ReturnType<StructuredAgentSessionHostSession['journal']['physicalCursor']>
  revision: number | undefined
  admitted: number
}

export type StructuredAgentSessionIdleCutDeps = {
  sessions: ReadonlyMap<string, StructuredAgentSessionHostSession>
  deliveryActive: (sessionId: string) => boolean
  childWorkOpen: (sessionId: string) => boolean
  providerHoldsDispatch: (sessionId: string) => boolean
  admittedSendCount: (sessionId: string) => number
  /** `onlyIf` is decided at the instant the child would be marked closing. */
  stopAgent: (sessionId: string, onlyIf?: () => boolean) => Promise<void>
}

export function structuredAgentSessionIdleCutSnapshot(
  session: StructuredAgentSessionHostSession,
  child: RunningChild,
  admitted: number
): StructuredAgentSessionIdleCutSnapshot {
  return {
    session,
    child,
    cursor: session.journal.cursor(),
    physical: session.journal.physicalCursor(),
    revision: session.operationalRevision,
    admitted
  }
}

/**
 * `stopped`: the guard admitted the stop and the child is gone, so the conversation may close.
 * `kept`: something changed since the snapshot, or the window no longer applies; the agent keeps
 * running. `unsettled`: admitted, but the child is still indexed; the next tick decides again.
 * An unproven exit throws, as on main, and leaves the close for the next tick to rejoin.
 */
export async function cutIdleStructuredAgentSessionChild(
  deps: StructuredAgentSessionIdleCutDeps,
  sessionId: string,
  snapshot: StructuredAgentSessionIdleCutSnapshot,
  windowElapsed: () => boolean
): Promise<'stopped' | 'kept' | 'unsettled'> {
  const { session, child } = snapshot
  let admitted = false
  await deps.stopAgent(sessionId, () => {
    admitted =
      deps.sessions.get(sessionId) === session &&
      session.child === child &&
      !child.close &&
      sameJournalCursor(snapshot.cursor, session.journal.cursor()) &&
      sameJournalCursor(snapshot.physical, session.journal.physicalCursor()) &&
      snapshot.revision === session.operationalRevision &&
      snapshot.admitted === deps.admittedSendCount(sessionId) &&
      !deps.deliveryActive(sessionId) &&
      !deps.childWorkOpen(sessionId) &&
      !deps.providerHoldsDispatch(sessionId) &&
      windowElapsed()
    return admitted
  })
  if (!admitted) {
    return 'kept'
  }
  return session.child === child ? 'unsettled' : 'stopped'
}
