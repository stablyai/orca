// Edits to an ordered fallback-agent list; every result is a list the host would save as is.
import {
  FALLBACK_AGENT_CHOICES,
  FALLBACK_AGENTS_MAX,
  normalizeFallbackAgentList,
  type FallbackAgentId
} from '../../../../../shared/settings/shared-fallback-agents'

/** `list` with the agent at `index` moved one place up (-1) or down (1); unchanged at either end. */
export function moveFallbackAgent(
  list: readonly FallbackAgentId[],
  index: number,
  delta: -1 | 1
): FallbackAgentId[] {
  const to = index + delta
  if (index < 0 || index >= list.length || to < 0 || to >= list.length) {
    return [...list]
  }
  const next = [...list]
  ;[next[index], next[to]] = [next[to]!, next[index]!]
  return next
}

/** `list` with `agent` last, unless it is already listed or the list is full. */
export function addFallbackAgent(
  list: readonly FallbackAgentId[],
  agent: FallbackAgentId
): FallbackAgentId[] {
  return normalizeFallbackAgentList([...list, agent])
}

export function removeFallbackAgent(
  list: readonly FallbackAgentId[],
  agent: FallbackAgentId
): FallbackAgentId[] {
  return list.filter((entry) => entry !== agent)
}

/** The agents the Add menu offers: none once the list is full, and none already listed. */
export function addableFallbackAgents(
  list: readonly FallbackAgentId[],
  choices: readonly FallbackAgentId[] = FALLBACK_AGENT_CHOICES
): FallbackAgentId[] {
  return list.length >= FALLBACK_AGENTS_MAX ? [] : choices.filter((agent) => !list.includes(agent))
}
