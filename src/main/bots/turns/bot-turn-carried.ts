// What each send gave a bot chat's agent, so one withdrawn before it ran can be taken back.
import type { AgentSessionBotContextKeys } from '../../../shared/agent-session/lifecycle/agent-session-record'
import type { StructuredAgentSessionUnrunContext } from '../../native-chat/agent-session-wire/structured-agent-session-turn-context'
import { UNKNOWN_CONTEXT_KEY as UNKNOWN_KEY } from '../../runtime/agent-session/records/agent-session-instructions-receipt'
import type { BotTurnNote } from '../items/bot-idle-items-note'
import { type BotTurnGiven, lastBotMemoryText } from './bot-turn-given'
import { botListKey, unrunBotLists } from './bot-turn-lists'

export type BotTurnCarried = {
  id: string
  soul?: boolean
  memory?: boolean
  /** The memory/ files it told of, by name. */
  topics?: readonly string[]
  skills?: boolean
  firstRunRules?: boolean
  orcaRules?: boolean
  idleItems?: boolean
  /** Forgets that its notes were said. */
  unsayNote?: () => void
}

/** Far more sends than can wait on one agent at once. */
const KEPT_SENDS = 32

export function carriedBotTurn(
  home: { carried: Pick<BotTurnCarried, 'soul' | 'memory' | 'topics'> },
  skills: object | null,
  firstRunRules: string | null,
  note: BotTurnNote | null
): Omit<BotTurnCarried, 'id'> {
  return {
    ...home.carried,
    skills: skills !== null,
    firstRunRules: firstRunRules !== null,
    idleItems: note?.idleKey !== undefined,
    unsayNote: note?.unsay
  }
}

export function withBotTurnCarried(
  carried: readonly BotTurnCarried[],
  sent: BotTurnCarried
): readonly BotTurnCarried[] {
  const last = carried.at(-1)
  return last?.id === sent.id
    ? [...carried.slice(0, -1), { ...last, ...sent }]
    : [...carried, sent].slice(-KEPT_SENDS)
}

/** What the agent holds once `id` is known never to have run, and the receipts to overwrite. */
export function unrunBotTurn(
  entry: BotTurnGiven,
  id: string
): { fields: Partial<BotTurnGiven>; context: StructuredAgentSessionUnrunContext } | null {
  const sent = entry.carried.find((turn) => turn.id === id)
  const lists = unrunBotLists(entry.lists, id)
  if (!sent && !lists) {
    return null
  }
  // Whole replacements: a later one stands on its own. A memory change builds on those before it.
  const newest = (part: 'soul' | 'skills' | 'orcaRules'): boolean =>
    entry.carried.findLast((turn) => turn[part])?.id === id
  const soul = newest('soul')
  const orcaRules = newest('orcaRules')
  const carried = entry.carried.filter((turn) => turn.id !== id)
  const keys: AgentSessionBotContextKeys = {
    ...(lists ? { recentChats: botListKey(lists) } : {}),
    ...(soul ? { soul: UNKNOWN_KEY } : {}),
    ...(sent?.memory ? { memory: UNKNOWN_KEY } : {}),
    ...(sent?.idleItems ? { idleItems: '[]' } : {})
  }
  return {
    fields: {
      carried,
      ...(lists ? { lists } : {}),
      ...(soul ? { soul: null } : {}),
      ...(sent?.memory ? { memory: null, memoryText: null } : {}),
      lastHad: {
        soul: entry.soul ?? entry.lastHad.soul,
        memory: entry.memory ?? entry.lastHad.memory,
        memoryText: lastBotMemoryText(entry)
      },
      ...(sent?.topics && entry.topics
        ? {
            topics: new Map([
              ...entry.topics,
              ...sent.topics.map((name) => [name, { fingerprint: '', text: null }] as const)
            ])
          }
        : {}),
      ...(newest('skills') ? { skills: null } : {}),
      ...(sent?.firstRunRules
        ? { firstRunRulesGiven: carried.some((turn) => turn.firstRunRules) }
        : {}),
      ...(sent?.idleItems ? { idleItems: '[]' } : {}),
      ...(orcaRules ? { orcaRules: { ...entry.orcaRules, held: null, recorded: UNKNOWN_KEY } } : {})
    },
    context: { keys, ...(orcaRules ? { instructionsKey: UNKNOWN_KEY } : {}) }
  }
}
