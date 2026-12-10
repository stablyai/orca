import { useMemo, useRef } from 'react'
import type { NativeChatMessage } from '../../../../../src/shared/native-chat/native-chat-types'
import type { NativeChatTurnJournal } from '../../../../../src/shared/native-chat/transcript/turns/native-chat-turn-membership'
import {
  mobileNativeChatChildRowGroups,
  mobileNativeChatChildTurnKeys,
  projectMobileNativeChatChildRows
} from '../transcript/projection/mobile-native-chat-subagent-scope'

type ChildProjection = {
  group: readonly NativeChatMessage[]
  turns: readonly (string | undefined)[]
  rows: readonly NativeChatMessage[]
}

function sameProjectionInput(
  prev: ChildProjection,
  group: readonly NativeChatMessage[],
  turns: readonly (string | undefined)[]
): boolean {
  return (
    prev.group.length === group.length &&
    prev.group.every((message, i) => message === group[i] && prev.turns[i] === turns[i])
  )
}

/** Each subagent's projected rows, derived from the same live journal the conversation reads. */
export function useMobileStructuredSubagentRows(
  agent: string | null,
  messages: readonly NativeChatMessage[],
  journal?: NativeChatTurnJournal | null
): ReadonlyMap<string, readonly NativeChatMessage[]> {
  const cache = useRef<{
    agent: string | null
    children: Map<string, ChildProjection>
    result: ReadonlyMap<string, readonly NativeChatMessage[]>
  }>({ agent: null, children: new Map(), result: new Map() })
  return useMemo(() => {
    const prev = cache.current
    if (!agent) {
      return prev.result.size === 0 ? prev.result : new Map<string, readonly NativeChatMessage[]>()
    }
    // The journal's effect on a child is fully captured by its rows' turn keys, so it is not a cache key.
    const reusable = prev.agent === agent
    const groups = mobileNativeChatChildRowGroups(messages)
    const turnById = mobileNativeChatChildTurnKeys(messages, agent, journal)
    const children = new Map<string, ChildProjection>()
    let changed = !reusable || groups.size !== prev.children.size
    for (const [agentId, group] of groups) {
      const turns = group.map((message) => turnById.get(message.id))
      const before = reusable ? prev.children.get(agentId) : undefined
      if (before && sameProjectionInput(before, group, turns)) {
        children.set(agentId, before)
      } else {
        changed = true
        children.set(agentId, {
          group,
          turns,
          rows: projectMobileNativeChatChildRows(group, agent, turnById)
        })
      }
    }
    const result = changed
      ? new Map(Array.from(children, ([id, child]) => [id, child.rows]))
      : prev.result
    cache.current = { agent, children, result }
    return result
  }, [agent, messages, journal])
}
