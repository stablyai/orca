import { useSyncExternalStore } from 'react'
import type { AgentSessionRegisteredAgent } from '#shared/agent-session/agent-discovery/agent-session-registered-agents'
import { createListenerSet } from '#shared/collections/listener-set'

// Kept while a computer is away. Two computers can share an ID: the last one read draws it.
const marks = new Map<string, AgentSessionRegisteredAgent>()
const listeners = createListenerSet()

export function rememberRegisteredAgentMarks(
  rows: readonly AgentSessionRegisteredAgent[] | null
): void {
  rows?.forEach((row) => marks.set(row.agent, row))
  listeners.notify()
}

/** The logo and name a computer gave its agent, for icons drawn from the ID alone. */
export function useRegisteredAgentMark(agent: string): AgentSessionRegisteredAgent | undefined {
  return useSyncExternalStore(listeners.subscribe, () => marks.get(agent))
}
