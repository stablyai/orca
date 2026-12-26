import {
  readAgentJournalTurn,
  agentJournalTurnBody
} from '../../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import type { AgentJournalItemBody } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  isProviderTimelineTurnInNamespace,
  providerTimelineTurnKeyPart,
  spellProviderTimelineKey
} from '../../agent-session-timeline/provider-timeline-identity'
import { vibeString, type VibeObject } from '../../transcript-history/mistral-vibe/vibe-wire-values'

export type VibeForkMapping = {
  source: string
  target: string
  entries: Record<string, string>
  nativeTurns?: Record<string, string>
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

export function vibeEntryRangeKey(first: string, last: string): string {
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
  if (mapping.nativeTurns && Object.hasOwn(mapping.nativeTurns, key)) {
    return spellProviderTimelineKey(mapping.target, {
      source: 'provider',
      value: mapping.nativeTurns[key]!
    })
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
    ? spellProviderTimelineKey(mapping.target, {
        source: 'provider',
        value: vibeEntryRangeKey(first, last)
      })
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

export function createVibeForkMapping(
  source: string,
  target: string,
  expected: VibeObject[],
  history: VibeObject[]
): VibeForkMapping | null {
  const groups = new Map<string, [string, string]>()
  const entries = new Map<string, string>()
  const aliases = new Map<string, string>()
  const nativeTurns = new Map<string, string>()
  const importedTurns = new Set<string>()
  const turnOwners = new Map<string, string>()
  for (const [i, e] of expected.entries()) {
    const copied = history[i]!
    if (typeof e.turnId === 'string') {
      if (typeof copied.turnId === 'string') {
        const previous = nativeTurns.get(e.turnId)
        const owner = turnOwners.get(copied.turnId)
        if ((previous && previous !== copied.turnId) || (owner && owner !== e.turnId)) {
          return null
        }
        nativeTurns.set(e.turnId, copied.turnId)
        turnOwners.set(copied.turnId, e.turnId)
      } else {
        importedTurns.add(e.turnId)
      }
    }
    if (e.type !== 'message' || e.role !== 'user') {
      continue
    }
    const id = vibeString(e.id)
    const childId = vibeString(copied.id)
    const turn = typeof e.turnId === 'string' ? e.turnId : id
    entries.set(id, childId)
    aliases.set(id, turn)
    groups.set(turn, [groups.get(turn)?.[0] ?? childId, childId])
  }
  for (const [id, turn] of aliases) {
    groups.set(id, groups.get(turn)!)
  }
  for (const turn of importedTurns) {
    if (!groups.has(turn) || nativeTurns.has(turn)) {
      return null
    }
  }
  return {
    source,
    target,
    entries: Object.fromEntries(entries),
    turns: Object.fromEntries(groups),
    ...(nativeTurns.size ? { nativeTurns: Object.fromEntries(nativeTurns) } : {})
  }
}
