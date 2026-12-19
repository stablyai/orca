import type { BotTurnNote } from './bot-active-work'
import type { BotMemoryRecord } from './bot-memory-record'
import { type BotHomeFiles, type BotRulesOwner, botRulesBlock } from './bot-preamble'
import type { Held } from './bot-turn-context-types'
import type { BotTurnGiven as Given } from './bot-turn-given'
import {
  type BotMemoryTopics,
  botMemoryTopicsKey,
  botTurnFingerprint as fingerprint
} from './bot-turn-memory-update'
import { withBotRulesUpdate } from './bot-turn-rules-update'
import type { StructuredAgentSessionTurnContextPlan as TurnPlan } from '../native-chat/agent-session-wire/structured-agent-session-turn-context'

type GivenFields = Partial<Omit<Given, 'botId' | 'folder'>>
type UpdateGiven = (sessionId: string, fields: GivenFields) => void

export const noteContextKeys = (
  note: BotTurnNote | null
): { idleItems?: string; personTurns?: string } => ({
  ...(note?.idleKey ? { idleItems: note.idleKey } : {}),
  ...(note?.turns ? { personTurns: note.turns } : {})
})

export function startBotTurnMemory(
  nativeOn: boolean,
  wasNativeOn: boolean,
  record: Pick<BotMemoryRecord, 'started'>,
  botId: string,
  memory: string | null
): void {
  if (nativeOn && !wasNativeOn) {
    record.started(botId, memory)
  }
}

export function botTurnMemoryStartFields(
  nativeOn: boolean,
  files: BotHomeFiles,
  topics: BotMemoryTopics,
  receiptVersion: number,
  entry: Pick<Given, 'topics'>
): GivenFields {
  return {
    nativeMemoryOn: nativeOn,
    memoryAtStart: nativeOn ? fingerprint(files.memory) : null,
    receiptAtStart: nativeOn ? { memory: files.memory, topics, version: receiptVersion } : null,
    topicsAtStart: nativeOn ? botMemoryTopicsKey(topics) : null,
    ...(nativeOn && !entry.topics ? { topics } : {})
  }
}

export function activateBotTurn(
  given: ReadonlyMap<string, Given>,
  update: UpdateGiven,
  sessionId: string,
  extra?: GivenFields
): void {
  const entry = given.get(sessionId)
  if (entry) {
    update(sessionId, { ...extra, turnEpoch: entry.turnEpoch + 1, turnActive: true })
  }
}

/** Orca's Tools and Rules, under the bot's current name, go first, where they outrank memory. */
export function reconcileBotOrcaRules(
  currentBot: (botId: string) => BotRulesOwner | null,
  update: UpdateGiven,
  sessionId: string,
  entry: Pick<Given, 'botId' | 'orcaRules'>,
  held: Held,
  plan: TurnPlan | null
): ReturnType<typeof withBotRulesUpdate> {
  const bot = currentBot(entry.botId)
  const { agent, block, name } = entry.orcaRules
  const known = {
    ...entry.orcaRules,
    block: agent ? botRulesBlock(agent, bot) : block,
    name: bot?.name ?? name
  }
  return withBotRulesUpdate(known, held, plan, (orcaRules) => update(sessionId, { orcaRules }))
}
