import { useSyncExternalStore } from 'react'
import type { AgentSessionRegisteredAgent } from '#shared/agent-session/agent-discovery/agent-session-registered-agents'
import { createListenerSet } from '#shared/collections/listener-set'
import {
  mobileAgentHostKey,
  UNRESOLVED_MOBILE_AGENT_HOST,
  useMobileAgentHostScope
} from './mobile-agent-host-context'

// Scoped per paired computer / relayed server so identical custom IDs never overwrite another host.
const marksByHost = new Map<string, Map<string, AgentSessionRegisteredAgent>>()
const versionByHost = new Map<string, number>()
// Fallback only when a caller has no host context at all.
const lastReadMarks = new Map<string, AgentSessionRegisteredAgent>()
const listeners = createListenerSet()
let globalVersion = 0

function samePresentation(
  a: AgentSessionRegisteredAgent | undefined,
  b: AgentSessionRegisteredAgent
): boolean {
  return (
    a !== undefined &&
    a.agent === b.agent &&
    a.displayName === b.displayName &&
    a.iconUrl === b.iconUrl &&
    a.iconMonochrome === b.iconMonochrome &&
    a.custom === b.custom
  )
}

export function rememberRegisteredAgentMarks(
  rows: readonly AgentSessionRegisteredAgent[] | null,
  hostId?: string | null
): void {
  if (!rows) {
    return
  }
  const scope = mobileAgentHostKey(hostId)
  const deduped = new Map<string, AgentSessionRegisteredAgent>()
  for (const row of rows) {
    deduped.set(row.agent, row)
  }

  let changed = false
  if (scope !== undefined) {
    if (scope === UNRESOLVED_MOBILE_AGENT_HOST) {
      return
    }
    const prevHost = marksByHost.get(scope)
    const nextHost = new Map<string, AgentSessionRegisteredAgent>()
    let hostChanged = !prevHost || prevHost.size !== deduped.size
    for (const [agent, row] of deduped) {
      const prevRow = prevHost?.get(agent)
      if (samePresentation(prevRow, row)) {
        nextHost.set(agent, prevRow!)
      } else {
        nextHost.set(agent, row)
        hostChanged = true
      }
    }
    if (hostChanged) {
      marksByHost.set(scope, nextHost)
      versionByHost.set(scope, (versionByHost.get(scope) ?? 0) + 1)
      changed = true
    }
  }

  for (const [agent, row] of deduped) {
    const prev = lastReadMarks.get(agent)
    if (!samePresentation(prev, row)) {
      const canonical = scope !== undefined ? marksByHost.get(scope)?.get(agent) : undefined
      lastReadMarks.set(agent, canonical && samePresentation(canonical, row) ? canonical : row)
      changed = true
    }
  }

  if (changed) {
    globalVersion += 1
    listeners.notify()
  }
}

/** Looks up a registered agent strictly within `hostId` when given; falls back to last-read only when unscoped. */
export function getRegisteredAgentMark(
  agent: string,
  hostId?: string | null
): AgentSessionRegisteredAgent | undefined {
  const scope = mobileAgentHostKey(hostId)
  if (scope !== undefined) {
    return marksByHost.get(scope)?.get(agent)
  }
  return lastReadMarks.get(agent)
}

export function resolveMobileRegisteredAgentName(
  agent: string,
  hostId?: string | null
): string | undefined {
  const name = getRegisteredAgentMark(agent, hostId)?.displayName?.trim()
  return name || undefined
}

export function registeredAgentMarksVersion(hostId?: string | null): number {
  const scope = mobileAgentHostKey(hostId)
  return scope !== undefined ? (versionByHost.get(scope) ?? 0) : globalVersion
}

export const subscribeRegisteredAgentMarks = listeners.subscribe

/** The logo and name a computer gave its agent, for icons drawn from the ID alone. */
export function useRegisteredAgentMark(
  agent: string,
  hostId?: string | null
): AgentSessionRegisteredAgent | undefined {
  const contextHost = useMobileAgentHostScope()
  const scope = mobileAgentHostKey(hostId ?? contextHost)
  return useSyncExternalStore(listeners.subscribe, () => getRegisteredAgentMark(agent, scope))
}
