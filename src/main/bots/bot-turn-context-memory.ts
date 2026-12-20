import type { AgentSessionBotContextKeys } from '../../shared/agent-session/lifecycle/agent-session-record'
import type { BotTurnNote } from './bot-active-work'
import type { BotMemoryRecord } from './bot-memory-record'
import { type BotHomeFiles, type BotRulesOwner, botRulesBlock } from './bot-preamble'
import { type BotTurnEndMemory, endBotTurnMemory } from './bot-turn-end-memory'
import {
  clearedBotTurnFiles,
  launchedBotTurnGiven,
  type BotTurnGiven as Given
} from './bot-turn-given'
import { type BotTurnLinkedSkills, linkedProjectsKey } from './bot-turn-linked-skills'
import type { BotFirstRun, Held } from './bot-turn-context-types'
import {
  type BotMemoryTopics,
  botMemoryTopicsKey,
  botTurnFingerprint as fingerprint
} from './bot-turn-memory-update'
import {
  botLaunchedInstructions,
  type BotLaunchedRules,
  withBotRulesUpdate
} from './bot-turn-rules-update'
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

export function launchBotTurn(
  input: {
    sessionId: string
    botId: string
    folder: string
    files: BotHomeFiles
    delivered: boolean
    orcaRules: BotLaunchedRules
    resumed: boolean
    recordedKeys?: AgentSessionBotContextKeys
    nativeMemoryOn?: boolean
  },
  deps: {
    liveNativeMemoryOn: (botId: string) => boolean
    clearPendingEnds: (sessionId: string) => void
    record: Pick<BotMemoryRecord, 'started' | 'version'>
    given: Map<string, Given>
    update: UpdateGiven
    linkedSkills: BotTurnLinkedSkills
    readTopics: (folder: string) => Promise<BotMemoryTopics>
  }
): void {
  const { sessionId, botId, folder, files, delivered, orcaRules, resumed, recordedKeys } = input
  if (!resumed) {
    deps.clearPendingEnds(sessionId)
  }
  const nativeOn = input.nativeMemoryOn ?? deps.liveNativeMemoryOn(botId)
  if (nativeOn) {
    deps.record.started(botId, files.memory)
  }
  deps.given.set(
    sessionId,
    launchedBotTurnGiven({
      botId,
      folder,
      nativeMemoryOn: nativeOn,
      files: nativeOn ? files : { soul: files.soul, memory: null },
      delivered,
      memoryRecord: nativeOn ? deps.record.version(botId) : 0,
      skillProjects: linkedProjectsKey(
        deps.linkedSkills.launchScanned(sessionId),
        deps.linkedSkills.launchDisabledSkills?.(sessionId)
      ),
      orcaRules,
      prior: deps.given.get(sessionId),
      resumed,
      recordedKeys
    })
  )
  // A resumed conversation keeps the memory/ it saw, so its first turn tells what changed since.
  // Otherwise what memory/ held at launch is what the agent can have read; a turn before this lands
  // takes it.
  if (!nativeOn || !deps.liveNativeMemoryOn(botId) || deps.given.get(sessionId)?.topics) {
    return
  }
  const epoch = deps.given.get(sessionId)?.turnEpoch
  void deps.readTopics(folder).then((topics) => {
    if (!deps.liveNativeMemoryOn(botId) || deps.given.get(sessionId)?.turnEpoch !== epoch) {
      return
    }
    if (deps.given.get(sessionId)?.topics === null) {
      deps.update(sessionId, { topics })
    }
  })
}

export function trackBotTurnEnd(
  memory: Omit<BotTurnEndMemory, 'isNativeMemoryEnabled'>,
  isNativeMemoryEnabled: (botId: string) => boolean,
  track: (sessionId: string, done: Promise<unknown>) => void,
  sessionId: string,
  turnId: string,
  readItems: Parameters<typeof endBotTurnMemory>[3],
  writeNote?: Parameters<typeof endBotTurnMemory>[4],
  recordBotContextKeys?: Parameters<typeof endBotTurnMemory>[5]
): void {
  const done = endBotTurnMemory(
    { ...memory, isNativeMemoryEnabled },
    sessionId,
    turnId,
    readItems,
    writeNote,
    recordBotContextKeys
  )
  if (done) {
    track(sessionId, done)
  }
}

export function compactBotTurn(
  given: ReadonlyMap<string, Given>,
  update: UpdateGiven,
  compactions: Map<string, number>,
  sessionId: string
): void {
  compactions.set(sessionId, (compactions.get(sessionId) ?? 0) + 1)
  const entry = given.get(sessionId)
  if (entry) {
    update(sessionId, clearedBotTurnFiles(entry))
  }
}

export function launchedBotInstructions(given: ReadonlyMap<string, Given>, sessionId: string) {
  const entry = given.get(sessionId)
  return entry
    ? { ...botLaunchedInstructions(entry.orcaRules), botContextKeys: entry.launchedHomeKeys }
    : null
}

export function trackBotTurnReplied(
  firstRun: BotFirstRun,
  given: ReadonlyMap<string, Given>,
  track: (sessionId: string, done: Promise<unknown>) => void,
  sessionId: string,
  turnId: string,
  readItems: Parameters<BotFirstRun['turnReplied']>[3]
): void {
  const entry = given.get(sessionId)
  const done = entry?.firstRunRulesGiven
    ? firstRun.turnReplied(entry.botId, sessionId, turnId, readItems)
    : null
  if (done) {
    track(sessionId, done)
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
  plan: TurnPlan | null,
  nativeMemoryOn?: boolean
): ReturnType<typeof withBotRulesUpdate> {
  const bot = currentBot(entry.botId)
  const owner =
    bot && nativeMemoryOn !== undefined ? { ...bot, nativeMemory: { on: nativeMemoryOn } } : bot
  const { agent, block, name } = entry.orcaRules
  const known = {
    ...entry.orcaRules,
    block: agent ? botRulesBlock(agent, owner) : block,
    name: owner?.name ?? name
  }
  return withBotRulesUpdate(known, held, plan, (orcaRules) => update(sessionId, { orcaRules }))
}
