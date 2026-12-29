// What each send gave a bot chat's agent, so one withdrawn before it ran can be taken back.
import type { AgentSessionBotContextKeys } from '#shared/agent-session/lifecycle/agent-session-record'
import type { StructuredAgentSessionUnrunContext } from '../../native-chat/agent-session-wire/structured-agent-session-turn-context'
import type { BotTurnNote } from '../items/bot-idle-items-note'
import type { BotTurnGiven } from './bot-turn-given'
import { botListKey, unrunBotLists } from './bot-turn-lists'

export type BotTurnCarried = {
  id: string
  soul?: boolean
  system?: boolean
  workerTemplates?: boolean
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

/** Matches no key and still reads as a receipt: null would read as a rewind. */
const UNKNOWN_KEY = '?'
/** Far more sends than can wait on one agent at once. */
const KEPT_SENDS = 32

export function carriedBotTurn(
  home: {
    carried: Pick<BotTurnCarried, 'soul' | 'system' | 'workerTemplates' | 'memory' | 'topics'>
  },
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
  const newest = (part: 'soul' | 'system' | 'workerTemplates' | 'skills' | 'orcaRules'): boolean =>
    entry.carried.findLast((turn) => turn[part])?.id === id
  const soul = newest('soul')
  const system = newest('system')
  const workerTemplates = newest('workerTemplates')
  const orcaRules = newest('orcaRules')
  const carried = entry.carried.filter((turn) => turn.id !== id)
  const keys: AgentSessionBotContextKeys = {
    ...(lists ? { recentChats: botListKey(lists) } : {}),
    ...(soul ? { soul: UNKNOWN_KEY } : {}),
    ...(system ? { system: UNKNOWN_KEY } : {}),
    ...(workerTemplates ? { workerTemplates: UNKNOWN_KEY } : {}),
    ...(sent?.memory ? { memory: UNKNOWN_KEY } : {}),
    ...(sent?.idleItems ? { idleItems: '[]' } : {})
  }
  return {
    fields: {
      carried,
      ...(lists ? { lists } : {}),
      ...(soul ? { soul: null } : {}),
      // UNKNOWN_KEY (non-null) ensures retry resends both non-empty edits and empty removals.
      ...(system ? { system: UNKNOWN_KEY } : {}),
      ...(workerTemplates ? { workerTemplates: UNKNOWN_KEY } : {}),
      ...(sent?.memory ? { memory: null, memoryText: null } : {}),
      lastHad: {
        soul: entry.soul ?? entry.lastHad.soul,
        memory: entry.memory ?? entry.lastHad.memory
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
