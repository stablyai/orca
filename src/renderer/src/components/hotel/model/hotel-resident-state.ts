// What can be said about a resident right now, from current evidence only: history, verdicts and
// session boundaries never prove presence, and missing evidence stays unknown.
import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import { resolveAgentRowState } from '../../../../../shared/agent-status/presentation/agent-row-decay-state'
import type {
  HotelSourceSession,
  HotelSourceSubagent,
  HotelState,
  HotelStateReason
} from './hotel-residents'

function isLiveNonAgentChild(child: NonNullable<AgentStatusEntry['children']>[number]): boolean {
  return (
    child.kind !== 'agent' &&
    child.membership === 'live' &&
    child.state !== 'done' &&
    child.state !== 'idle'
  )
}

/** The lead's turn is over and only background work it started keeps the row working: Orca's
 *  background wait (agentBackgroundWait), read from the child views a renderer row carries. */
function isBackgroundWait(entry: AgentStatusEntry): boolean {
  const lead = entry.mainAgent
  return (
    entry.state === 'working' &&
    entry.workingMode === 'monitoring' &&
    lead?.state === 'done' &&
    lead.outcome !== 'cancellation' &&
    lead.outcome !== 'failure' &&
    (entry.children ?? []).some(isLiveNonAgentChild)
  )
}

/** State from current evidence only; history, verdicts and boundaries never prove presence. */
export function hotelSessionState(
  source: Pick<
    HotelSourceSession,
    'entry' | 'rowState' | 'hasLivePty' | 'chatSessionId' | 'hostAvailable' | 'reconfirming'
  >,
  now: number
): { state: HotelState; reason: HotelStateReason } {
  if (!source.hostAvailable) {
    return { state: 'unknown', reason: 'disconnected' }
  }
  if (source.reconfirming) {
    return { state: 'unknown', reason: 'unconfirmed' }
  }
  const entry = source.entry
  if (!entry) {
    // A title proves activity only while it shows it, and needs a live terminal behind it.
    if (!source.hasLivePty) {
      return { state: 'unknown', reason: 'not-live' }
    }
    if (source.rowState === 'working') {
      return { state: 'working', reason: 'working' }
    }
    if (source.rowState === 'waiting') {
      return { state: 'needs-you', reason: 'awaiting-input' }
    }
    if (source.rowState === 'blocked') {
      return { state: 'needs-you', reason: 'blocked' }
    }
    return { state: 'unknown', reason: 'title-only' }
  }
  if (entry.restoredUnconfirmed === true) {
    return { state: 'unknown', reason: 'unconfirmed' }
  }
  const rowState = resolveAgentRowState(entry, now, source.hasLivePty)
  if (rowState === 'unverifiable' || (rowState === 'idle' && entry.state !== 'done')) {
    return { state: 'unknown', reason: 'stale' }
  }
  if (rowState === 'working') {
    if (isBackgroundWait(entry)) {
      return { state: 'waiting-external', reason: 'background-wait' }
    }
    return entry.workingMode === 'monitoring'
      ? { state: 'working', reason: 'background-work' }
      : { state: 'working', reason: 'working' }
  }
  if (rowState === 'blocked') {
    return { state: 'needs-you', reason: 'blocked' }
  }
  if (rowState === 'waiting') {
    return { state: 'needs-you', reason: 'awaiting-input' }
  }
  // A finished turn is idle only while the session itself is still open: a live terminal agent,
  // or a chat whose host still holds its live session.
  const open = source.chatSessionId
    ? entry.structuredHostOwned === true
    : source.hasLivePty && entry.paneSleep === undefined
  return open
    ? { state: 'idle', reason: 'finished-turn' }
    : { state: 'unknown', reason: 'not-live' }
}

/** A child's claim is only as current as its parent's: beneath a parent whose own state is unknown,
 *  or whose host says child observation is unverifiable, a live claim asserts nothing. The child stays
 *  in the office as unknown rather than being dropped for missing evidence. */
export function hotelSubagentState(
  child: HotelSourceSubagent,
  parent: {
    state: { state: HotelState; reason: HotelStateReason }
    observation: AgentStatusEntry['subagentObservation']
  }
): { state: HotelState; reason: HotelStateReason } {
  if (parent.state.state === 'unknown') {
    return {
      state: 'unknown',
      reason: parent.state.reason === 'disconnected' ? 'disconnected' : 'stale'
    }
  }
  if (parent.observation === 'unverifiable') {
    return { state: 'unknown', reason: 'stale' }
  }
  switch (child.displayState) {
    case 'working':
      return { state: 'working', reason: 'working' }
    case 'monitoring':
      return { state: 'working', reason: 'background-work' }
    case 'waiting':
      return { state: 'needs-you', reason: 'awaiting-input' }
    case 'blocked':
      return { state: 'needs-you', reason: 'blocked' }
    case 'idle':
      return { state: 'idle', reason: 'finished-turn' }
    // A child whose turn just ended is not proven still present; its end is not a current state.
    case 'done':
    case 'failed':
    case 'interrupted':
      return { state: 'unknown', reason: 'not-live' }
    case 'unverifiable':
      return { state: 'unknown', reason: 'stale' }
  }
}
