import { useCallback, useSyncExternalStore } from 'react'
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
// The agent each pick was made over: once the chat runs any other, the pick is spent.
const pickedOver = new Map<string, string>()
// Picks an unconfirmed send carried, by its message id: retired once the journal records it.
const parked = new Map<string, { sessionId: string; agent: string }>()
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
  listeners.get(sessionId)?.forEach((listener) => listener())
}

/** Retires the pick a send carried, unless the user picked again meanwhile. */
export function retireMobileStructuredAgentSwitchPick(sessionId: string, agent: string): void {
  if (picks.get(sessionId) === agent && picks.delete(sessionId)) {
    pickedOver.delete(sessionId)
    listeners.get(sessionId)?.forEach((listener) => listener())
  }
}

/** The chat runs another agent than the one the pick was made over: whoever switched it, the pick
 *  was carried out or overtaken, and kept it would silently undo that switch. While the chat still
 *  runs the agent it was made over, the pick stays, a deliberate undo of a queued switch included. */
export function retireOvertakenMobileStructuredAgentSwitchPick(
  sessionId: string,
  running: string
): void {
  const picked = picks.get(sessionId)
  const over = pickedOver.get(sessionId)
  if (picked !== undefined && over !== undefined && over !== running) {
    retireMobileStructuredAgentSwitchPick(sessionId, picked)
  }
}

/** An unconfirmed send's pick stays pending, so a resend or the next message still switches. */
export function parkMobileStructuredAgentSwitchPick(
  sessionId: string,
  agent: string,
  clientMessageId: string
): void {
  parked.set(clientMessageId, { sessionId, agent })
}

/** The journal recorded an unconfirmed send (true) or its text went back to the composer (false). */
export function settleMobileStructuredAgentSwitchPick(
  clientMessageId: string,
  sent: boolean
): void {
  const pick = parked.get(clientMessageId)
  parked.delete(clientMessageId)
  if (pick && sent) {
    retireMobileStructuredAgentSwitchPick(pick.sessionId, pick.agent)
  }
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
