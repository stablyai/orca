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

// Per chat, the agent its next sends target; kept until another pick, as the desktop composer keeps it.
const picks = new Map<string, string>()
const listeners = new Map<string, Set<() => void>>()

export function readMobileStructuredAgentSwitchPick(sessionId: string): string | undefined {
  return isAgentSessionProviderSwitchReleased() ? picks.get(sessionId) : undefined
}

export function setMobileStructuredAgentSwitchPick(sessionId: string, agent: string): void {
  if (!isAgentSessionProviderSwitchReleased() || picks.get(sessionId) === agent) {
    return
  }
  picks.set(sessionId, agent)
  listeners.get(sessionId)?.forEach((listener) => listener())
}

/** Drops the pick once the host runs the picked agent, so a later switch elsewhere is not undone. */
export function clearMobileStructuredAgentSwitchPick(sessionId: string): void {
  if (picks.delete(sessionId)) {
    listeners.get(sessionId)?.forEach((listener) => listener())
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

/** A send names a target only for a pick of another agent; naming the running one could undo a
 *  switch made elsewhere that this phone has not heard of yet. */
export function mobileStructuredSendTargetSelection(
  sessionId: string,
  activeAgent: string
): StructuredAgentSessionTargetSelection | undefined {
  const picked = readMobileStructuredAgentSwitchPick(sessionId)
  return picked && picked !== activeAgent ? { agent: picked } : undefined
}

/** As desktop: only a composed message switches; an approval's words and Continue keep the agent. */
export function composedSendSelection<
  T extends { targetSelection?: StructuredAgentSessionTargetSelection }
>(
  selected: T,
  intent: { message?: true; usageLimitContinuationOfTurnItemId?: string } | undefined
): Omit<T, 'targetSelection'> | T {
  if (
    !selected.targetSelection ||
    (!intent?.message && !intent?.usageLimitContinuationOfTurnItemId)
  ) {
    return selected
  }
  const { targetSelection: _dropped, ...kept } = selected
  return kept
}
