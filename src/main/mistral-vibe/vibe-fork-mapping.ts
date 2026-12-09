import {
  readAgentJournalTurn,
  agentJournalTurnBody
} from '../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import type { AgentJournalItemBody } from '../../shared/agent-session/journal/agent-session-journal-types'
import {
  isProviderTimelineTurnInNamespace,
  providerTimelineTurnKeyPart,
  spellProviderTimelineKey
} from '../native-chat/agent-session-timeline/provider-timeline-identity'
import type { VibeObject } from './vibe-wire-values'

export type VibeForkMapping = {
  source: string
  target: string
  entries: Record<string, string>
  turns: Record<string, [string, string]>
}

export function vibeTurnKey(session: string, value: string): string | null {
  if (!value.startsWith('p:')) {
    return value
  }
  const key = providerTimelineTurnKeyPart(value)
  return isProviderTimelineTurnInNamespace(value, session) && key && !key.includes('#')
    ? decodeURIComponent(key)
    : null
}

function rangeKey(first: string, last: string): string {
  return JSON.stringify([first, last])
}
function parsedRange(key: string): [string, string] | null {
  if (!key.startsWith('[')) {
    return null
  }
  let value: unknown
  try {
    value = JSON.parse(key)
  } catch {
    return null
  }
  return Array.isArray(value) && value.length === 2 && value.every((id) => typeof id === 'string')
    ? [value[0], value[1]]
    : null
}

export function mappedVibeTurn(mapping: VibeForkMapping, id: string): string | undefined {
  const key = vibeTurnKey(mapping.source, id)
  if (!key) {
    return undefined
  }
  const inherited = parsedRange(key)
  const bounds = Object.hasOwn(mapping.turns, key) ? mapping.turns[key] : undefined
  const first =
    bounds?.[0] ??
    (inherited && Object.hasOwn(mapping.entries, inherited[0])
      ? mapping.entries[inherited[0]]
      : undefined)
  const last =
    bounds?.[1] ??
    (inherited && Object.hasOwn(mapping.entries, inherited[1])
      ? mapping.entries[inherited[1]]
      : undefined)
  return first && last
    ? spellProviderTimelineKey(mapping.target, { source: 'provider', value: rangeKey(first, last) })
    : undefined
}

export function vibeUserBounds(history: VibeObject[], session: string, identity: string) {
  const key = vibeTurnKey(session, identity)
  if (!key) {
    return null
  }
  const users = history.filter((e) => e.type === 'message' && e.role === 'user')
  const inherited = parsedRange(key)
  if (inherited) {
    const first = users.findIndex((e) => e.id === inherited[0])
    const last = users.findIndex((e) => e.id === inherited[1])
    return first !== -1 && last >= first ? { first: users[first]!, last: users[last]! } : null
  }
  const match = users.find((e) => e.id === key || e.turnId === key)
  if (!match) {
    return null
  }
  const group = match.turnId ? users.filter((e) => e.turnId === match.turnId) : [match]
  return { first: group[0]!, last: group.at(-1)! }
}

export function remapVibeTurnBody(mapping: VibeForkMapping, body: AgentJournalItemBody) {
  const turn = readAgentJournalTurn(body)
  if (!turn) {
    return null
  }
  const providerTurnId = mappedVibeTurn(mapping, turn.providerTurnId ?? turn.turnId)
  return providerTurnId
    ? agentJournalTurnBody({ ...turn, providerTurnId, turnId: providerTurnId })
    : null
}
