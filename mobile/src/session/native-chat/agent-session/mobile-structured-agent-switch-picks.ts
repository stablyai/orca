import { useCallback, useEffect, useSyncExternalStore } from 'react'
import type { AgentJournalSubmission } from '../../../../../src/shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionQueuedMessage } from '../../../../../src/shared/agent-session/requests/agent-session-queued-message-wire'
import { isAgentSessionProviderSwitchReleased } from '../../../../../src/shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release'
import type {
  StructuredAgentSessionSendControl,
  StructuredAgentSessionTargetSelection
} from '../../../../../src/shared/agent-session/requests/structured-agent-session-send-mutation'

/** What a chat's send carries besides its words. */
export type MobileStructuredSendSelection = Pick<
  StructuredAgentSessionSendControl,
  'options' | 'selection' | 'optionsAgent' | 'targetSelection'
>

// Per chat, the agent the next composed message targets. The send the host takes with it retires
// it (a queued card keeps its own target), so a pick never outlives its message to undo a later
// switch made elsewhere, and a pick of the running agent still goes out to undo a queued switch.
const picks = new Map<string, string>()
// The agent each pick was made over: once the chat runs another one this phone did not send, the
// pick is spent.
const pickedOver = new Map<string, string>()
// Targets this phone's sends handed the host, oldest first, until the chat is seen running them.
// Each keeps its messages' ids, marked once seen queued, so a deleted card's target expires.
type SentTarget = { agent: string; ids: Map<string, boolean> }
const sentTargets = new Map<string, SentTarget[]>()
// The agent last seen running per chat, to tell a switch from a re-render.
const lastRunning = new Map<string, string>()
// Unconfirmed sends' targets by message id; `superseded` once the user picked again, `landed` once
// the chat was seen running it before the journal confirmed the send.
const parked = new Map<
  string,
  { sessionId: string; agent: string; superseded: boolean; landed: boolean }
>()
const listeners = new Map<string, Set<() => void>>()

export function readMobileStructuredAgentSwitchPick(sessionId: string): string | undefined {
  return isAgentSessionProviderSwitchReleased() ? picks.get(sessionId) : undefined
}

export function setMobileStructuredAgentSwitchPick(
  sessionId: string,
  agent: string,
  running: string
): void {
  if (!isAgentSessionProviderSwitchReleased() || picks.get(sessionId) === agent) {
    return
  }
  picks.set(sessionId, agent)
  pickedOver.set(sessionId, running)
  // A late record of an older unconfirmed send still counts as this phone's switch, but must not
  // retire the new pick.
  for (const entry of parked.values()) {
    if (entry.sessionId === sessionId) {
      entry.superseded = true
    }
  }
  notify(sessionId)
}

/** Retires the pick a send carried, unless the user picked again meanwhile. */
export function retireMobileStructuredAgentSwitchPick(sessionId: string, agent: string): void {
  if (picks.get(sessionId) === agent && picks.delete(sessionId)) {
    pickedOver.delete(sessionId)
    notify(sessionId)
  }
}

/** The host took a send carrying `agent`: the pick is spent, and the switch it brings is our own. */
export function spendMobileStructuredAgentSwitchPick(
  sessionId: string,
  agent: string,
  clientMessageId: string
): void {
  recordSentTarget(sessionId, agent, clientMessageId)
  retireMobileStructuredAgentSwitchPick(sessionId, agent)
}

function recordSentTarget(sessionId: string, agent: string, clientMessageId: string): void {
  const sent = sentTargets.get(sessionId) ?? []
  const last = sent.at(-1)
  // Back-to-back sends to one agent land as one switch.
  if (last?.agent === agent) {
    last.ids.set(clientMessageId, last.ids.get(clientMessageId) ?? false)
  } else {
    sentTargets.set(sessionId, [...sent, { agent, ids: new Map([[clientMessageId, false]]) }])
  }
}

/** The chat's queue and journal as last read: a sent target whose every card left the queue
 *  without the journal recording its hand-off was deleted, so its agent arriving later is someone else's
 *  switch. Unread state (null) proves nothing. */
function pruneMobileStructuredAgentSwitchTargets(
  sessionId: string,
  queuedIds: ReadonlySet<string>,
  handedOffIds: ReadonlySet<string>
): void {
  const sent = sentTargets.get(sessionId)
  if (!sent) {
    return
  }
  for (const entry of sent) {
    for (const [id, seen] of entry.ids) {
      if (queuedIds.has(id)) {
        entry.ids.set(id, true)
      } else if (seen && !handedOffIds.has(id)) {
        entry.ids.delete(id)
      }
    }
  }
  const kept = sent.filter((entry) => entry.ids.size > 0)
  if (kept.length !== sent.length) {
    sentTargets.set(sessionId, kept)
  }
}

/** The host reports the chat running `running`. Our own sent switch landing rebases a later pick
 *  onto it; any other agent than the pick was made over means a switch made elsewhere carried the
 *  pick out or overtook it, and kept it would silently undo that switch. A pick of the agent it was
 *  made over, a deliberate undo of a queued switch, stays while the chat still runs that agent. */
export function observeMobileStructuredAgentSwitchRunning(
  sessionId: string,
  running: string
): void {
  const sent = sentTargets.get(sessionId) ?? []
  const own = sent.findIndex((entry) => entry.agent === running)
  const changed = lastRunning.has(sessionId) && lastRunning.get(sessionId) !== running
  lastRunning.set(sessionId, running)
  const picked = picks.get(sessionId)
  const over = pickedOver.get(sessionId)
  // An unconfirmed send's switch can land before the journal records the send.
  const parkedOwn = changed && markParkedLanded(sessionId, running)
  if (own !== -1 || parkedOwn) {
    // A target of the agent already running (an undo) has not landed: it consumes nothing.
    if (changed && own !== -1) {
      // Earlier targets were drained or dropped before this one ran.
      sentTargets.set(sessionId, sent.slice(own + 1))
    }
    if (picked !== undefined && over !== running) {
      pickedOver.set(sessionId, running)
    }
    return
  }
  if (changed) {
    // Someone else switched: what this phone sent before can no longer be told apart.
    sentTargets.delete(sessionId)
  }
  if (picked !== undefined && over !== undefined && over !== running) {
    retireMobileStructuredAgentSwitchPick(sessionId, picked)
  }
}

/** The queued cards the journal shows the host took, or null when a batch hides which. A drained
 *  card is recorded under a fresh id that names it; a batch names none of its cards. */
export function mobileStructuredQueuedHandOffs(
  submissions: readonly Pick<AgentJournalSubmission, 'clientMessageId' | 'queuedMessageId'>[]
): Set<string> | null {
  const ids = new Set<string>()
  for (const { queuedMessageId } of submissions) {
    if (queuedMessageId?.startsWith('queue-batch:')) {
      return null
    }
    if (queuedMessageId !== undefined) {
      ids.add(queuedMessageId)
    }
  }
  return ids
}

/** Prunes the chat's sent targets as its queue and journal are read. */
export function usePrunedMobileStructuredAgentSwitchTargets(
  sessionId: string | null,
  queuedMessages: readonly AgentSessionQueuedMessage[] | null,
  submissions: readonly AgentJournalSubmission[]
): void {
  useEffect(() => {
    const handedOff = mobileStructuredQueuedHandOffs(submissions)
    if (sessionId !== null && queuedMessages !== null && handedOff !== null) {
      pruneMobileStructuredAgentSwitchTargets(
        sessionId,
        new Set(queuedMessages.map((message) => message.messageId)),
        handedOff
      )
    }
  }, [queuedMessages, sessionId, submissions])
}

function markParkedLanded(sessionId: string, running: string): boolean {
  let landed = false
  for (const entry of parked.values()) {
    if (entry.sessionId === sessionId && entry.agent === running) {
      entry.landed = true
      landed = true
    }
  }
  return landed
}

/** An unconfirmed send's pick stays pending, so a resend or the next message still switches. */
export function parkMobileStructuredAgentSwitchPick(
  sessionId: string,
  agent: string,
  clientMessageId: string
): void {
  parked.set(clientMessageId, { sessionId, agent, superseded: false, landed: false })
}

/** The journal recorded an unconfirmed send (true) or its text went back to the composer (false). */
export function settleMobileStructuredAgentSwitchPick(
  clientMessageId: string,
  sent: boolean
): void {
  const entry = parked.get(clientMessageId)
  parked.delete(clientMessageId)
  if (!entry || !sent) {
    return
  }
  if (entry.landed) {
    // Already seen running: only a pick it still carries is spent.
    retireMobileStructuredAgentSwitchPick(entry.sessionId, entry.agent)
  } else if (entry.superseded) {
    recordSentTarget(entry.sessionId, entry.agent, clientMessageId)
  } else {
    spendMobileStructuredAgentSwitchPick(entry.sessionId, entry.agent, clientMessageId)
  }
}

function notify(sessionId: string): void {
  listeners.get(sessionId)?.forEach((listener) => listener())
}

function subscribe(sessionId: string, listener: () => void): () => void {
  const set = listeners.get(sessionId) ?? new Set()
  set.add(listener)
  listeners.set(sessionId, set)
  return () => {
    set.delete(listener)
    if (set.size === 0) {
      listeners.delete(sessionId)
    }
  }
}

export function useMobileStructuredAgentSwitchPick(sessionId: string | null): string | undefined {
  const sub = useCallback(
    (listener: () => void) => (sessionId ? subscribe(sessionId, listener) : () => {}),
    [sessionId]
  )
  return useSyncExternalStore(sub, () =>
    sessionId ? readMobileStructuredAgentSwitchPick(sessionId) : undefined
  )
}

/** The target a composed message carries: the chat's explicit pick, if any. */
export function mobileStructuredSendTargetSelection(
  sessionId: string
): StructuredAgentSessionTargetSelection | undefined {
  const picked = readMobileStructuredAgentSwitchPick(sessionId)
  return picked ? { agent: picked } : undefined
}

/** As desktop: only a message typed in the composer switches; answers, goal buttons, Continue and
 *  drained offline messages keep the running agent. */
export function composedSendSelection<
  T extends { targetSelection?: StructuredAgentSessionTargetSelection }
>(selected: T, intent: { composed?: true } | undefined): Omit<T, 'targetSelection'> | T {
  if (!selected.targetSelection || intent?.composed) {
    return selected
  }
  const { targetSelection: _dropped, ...kept } = selected
  return kept
}
