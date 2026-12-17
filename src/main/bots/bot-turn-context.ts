// A running bot chat hears of outside memory changes and receipts its own committed writes.
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import {
  type BotMemoryTopics,
  botMemoryTopicsKey,
  botTurnFingerprint as fingerprint,
  readBotMemoryTopics
} from './bot-turn-memory-update'
import { botListKey, botTurnListsUpdate, unrunBotLists } from './bot-turn-lists'
import type { BotTurnNotes } from './bot-turn-notes'
import { type BotTurnNoteRead, withNoteGiven } from './bot-active-work'
import {
  type BotTurnLinkedSkills,
  linkedProjectsKey,
  linkedSkillsUpdate as skillsUpdate,
  NO_BOT_TURN_LINKED_SKILLS,
  relinkedSkills
} from './bot-turn-linked-skills'
import type { BotTurnContext, BotFirstRun, Held } from './bot-turn-context-types'
import type { StructuredAgentSessionTurnContextPlan as TurnPlan } from '../native-chat/agent-session-wire/structured-agent-session-turn-context'
import { botLaunchedInstructions, withBotRulesUpdate } from './bot-turn-rules-update'
import {
  type BotTurnGiven as Given,
  botTurnHomeUpdate,
  clearedBotTurnFiles,
  createBotTurnEndWait,
  launchedBotTurnGiven,
  rewoundBotTurnFiles
} from './bot-turn-given'
import { NO_BOT_CHAT_JOURNAL } from './bot-turn-rows'
import { endBotTurnMemory } from './bot-turn-end-memory'
import { botRulesBlock, readBotHomeFiles } from './bot-preamble'
import { botTurnFirstRunRules, carriesBotFirstRunRules } from './bot-turn-first-run'
import type { BotHomeFilesystem } from './bot-home'
import { type BotMemoryRecord, createBotMemoryRecord } from './bot-memory-record'

export { BOT_MEMORY_UPDATED_NOTE } from '../../shared/bots/bot-memory-updated-note'

export type { BotTurnContext, BotFirstRun } from './bot-turn-context-types'

const NO_FIRST_RUN: BotFirstRun = { active: () => false, turnReplied: () => null }

export function createBotTurnContext(
  fs: Pick<BotHomeFilesystem, 'readText' | 'replaceText' | 'writeText'> &
    Partial<Pick<BotHomeFilesystem, 'listNames' | 'statFile' | 'makeDirectory' | 'fileMissing'>>,
  /** A new bot's first run in a session: its rules ride each turn there, until the owner's turn ends. */
  firstRun: BotFirstRun = NO_FIRST_RUN,
  /** Any conversation's rows, so a turn end hears of outside turns still running beside it. */
  chats = NO_BOT_CHAT_JOURNAL,
  /** Which worker a turn's conversation handed its code work to. */
  workNote: (
    sessionId: string,
    message: AgentJournalMessageItem
  ) => Promise<string | null> = async () => null,
  /** Each bot's MEMORY.md as Orca last recorded it, which Forget also updates. */
  record: Pick<
    BotMemoryRecord,
    'started' | 'version' | 'changedBesides' | 'removedSince' | 'after' | 'noted' | 'history'
  > = createBotMemoryRecord(fs),
  linkedSkills: BotTurnLinkedSkills = NO_BOT_TURN_LINKED_SKILLS,
  /** The chats and live work visible to this turn. */
  recentChats: BotTurnNotes['recentChats'] = async () => null,
  /** Idle work for this chat and, outside automation runs, its owner-question reminders. */
  turnNote: BotTurnNoteRead = async () => null,
  /** Current metadata, so a rename also reaches an already-running chat. */
  currentBotName: (botId: string) => string | null = () => null,
  turnEndWaitMs?: number
): BotTurnContext {
  const readTopics = (folder: string): Promise<BotMemoryTopics> => readBotMemoryTopics(fs, folder)
  // Per session, in memory: after a host restart, `launched` says what the relaunched agent read.
  const given = new Map<string, Given>()
  const compactions = new Map<string, number>()
  const compactionGeneration = (sessionId: string) => compactions.get(sessionId) ?? 0
  const turnEnd = createBotTurnEndWait(given, turnEndWaitMs)
  const firstRunEnd = createBotTurnEndWait(given, turnEndWaitMs)
  const storedAfterTurn = async (sessionId: string) => {
    await Promise.all([turnEnd.stored(sessionId), firstRunEnd.stored(sessionId)])
    return given.get(sessionId)
  }
  const update = (sessionId: string, fields: Partial<Omit<Given, 'botId' | 'folder'>>): void => {
    const entry = given.get(sessionId)
    if (entry) {
      given.set(sessionId, { ...entry, ...fields })
    }
  }
  const markTurnActive = (
    sessionId: string,
    extra?: Partial<Omit<Given, 'botId' | 'folder'>>
  ): void => {
    const entry = given.get(sessionId)
    if (entry) {
      update(sessionId, { ...extra, turnEpoch: entry.turnEpoch + 1, turnActive: true })
    }
  }
  /** A project linked or unlinked since launch makes the list the agent should have now. */
  const relinked = async (sessionId: string, entry: Given): Promise<Given> => {
    const next = await relinkedSkills(linkedSkills, sessionId, entry)
    if (next) {
      update(sessionId, next)
    }
    return given.get(sessionId) ?? entry
  }
  /** Orca's Tools and Rules, under the bot's current name, go first, where they outrank memory. */
  const withOrcaRules = (sessionId: string, entry: Given, held: Held, plan: TurnPlan | null) => {
    const known = {
      ...entry.orcaRules,
      ...(entry.orcaRules.agent ? { block: botRulesBlock(entry.orcaRules.agent) } : {}),
      name: currentBotName(entry.botId) ?? entry.orcaRules.name
    }
    return withBotRulesUpdate(known, held, plan, (orcaRules) => update(sessionId, { orcaRules }))
  }
  return {
    launched: (sessionId, botId, folder, files, delivered, orcaRules, resumed, recordedKeys) => {
      if (!resumed) {
        turnEnd.clear(sessionId)
        firstRunEnd.clear(sessionId)
      }
      record.started(botId, files.memory)
      given.set(
        sessionId,
        launchedBotTurnGiven({
          botId,
          folder,
          files,
          delivered,
          memoryRecord: record.version(botId),
          skillProjects: linkedProjectsKey(
            linkedSkills.launchScanned(sessionId),
            linkedSkills.launchDisabledSkills?.(sessionId)
          ),
          orcaRules,
          prior: given.get(sessionId),
          resumed,
          recordedKeys
        })
      )
      // A resumed conversation keeps the memory/ it saw, so its first turn tells what changed since.
      // Otherwise what memory/ held at launch is what the agent can have read; a turn before this lands
      // takes it.
      if (given.get(sessionId)?.topics) {
        return
      }
      void readTopics(folder).then((topics) => {
        if (given.get(sessionId)?.topics === null) {
          update(sessionId, { topics })
        }
      })
    },
    linkedSkillsLaunched: (sessionId, section, delivered) =>
      update(sessionId, { skillsNow: section, skills: delivered ? fingerprint(section) : null }),
    // A worker's report or an attachment starts turns too; outside changes to the bot's files and the
    // skills replacement must not wait for a person's words.
    launchedInstructions: (sessionId) => {
      const entry = given.get(sessionId)
      return entry
        ? { ...botLaunchedInstructions(entry.orcaRules), botContextKeys: entry.launchedHomeKeys }
        : null
    },
    compacted: (sessionId) => {
      compactions.set(sessionId, (compactions.get(sessionId) ?? 0) + 1)
      const entry = given.get(sessionId)
      if (entry) {
        update(sessionId, clearedBotTurnFiles(entry))
      }
    },
    compactionGeneration,
    unrun: (sessionId, id) => {
      const lists = unrunBotLists(given.get(sessionId)?.lists, id)
      if (!lists) {
        return undefined
      }
      update(sessionId, { lists })
      return { recentChats: botListKey(lists) }
    },
    launchUpdate: async (sessionId, message, held) => {
      const stored = await storedAfterTurn(sessionId)
      if (!stored) {
        return null
      }
      const gen = compactions.get(sessionId) ?? 0
      update(sessionId, rewoundBotTurnFiles(stored, held))
      const recordedIdle = (given.get(sessionId) ?? stored).idleItems
      const receiptVersion = record.version(stored.botId)
      const [entry, files, topics, unanswered] = await Promise.all([
        relinked(sessionId, stored),
        readBotHomeFiles(fs, stored.folder),
        readTopics(stored.folder),
        turnNote(sessionId, stored.botId, message, undefined, recordedIdle).catch(() => null)
      ])
      update(sessionId, {
        memoryAtStart: fingerprint(files.memory),
        receiptAtStart: { memory: files.memory, topics, version: receiptVersion },
        topicsAtStart: botMemoryTopicsKey(topics),
        ...(entry.topics ? {} : { topics })
      })
      const home = botTurnHomeUpdate(entry, files, topics, receiptVersion, false)
      const rules = carriesBotFirstRunRules(message)
        ? await botTurnFirstRunRules(fs, firstRun, sessionId, entry, files.soul)
        : null
      const skillsNow = skillsUpdate(entry)
      const text = [rules, ...home.updates, skillsNow?.text, unanswered?.text].filter(Boolean)
      const idleKey = unanswered?.idleKey
      const botContextKeys =
        home.contextKeys || idleKey
          ? { ...home.contextKeys, ...(idleKey ? { idleItems: idleKey } : {}) }
          : undefined
      const taken = withNoteGiven(unanswered, () => {
        if ((compactions.get(sessionId) ?? 0) !== gen) {
          return
        }
        update(sessionId, {
          ...home.given(),
          ...(skillsNow ? { skills: skillsNow.skills } : {}),
          ...(idleKey ? { idleItems: idleKey } : {})
        })
      })
      const plan =
        text.length === 0 && !unanswered
          ? null
          : {
              text: text.join('\n\n'),
              ...(home.note ? { note: home.note } : {}),
              ...(botContextKeys ? { botContextKeys } : {}),
              given: taken
            }
      return withOrcaRules(sessionId, entry, held, plan)
    },
    plan: async (sessionId, message, held, clientMessageId) => {
      const stored = await storedAfterTurn(sessionId)
      if (!stored) {
        return null
      }
      const gen = compactions.get(sessionId) ?? 0
      update(sessionId, rewoundBotTurnFiles(stored, held))
      const recordedIdle = (given.get(sessionId) ?? stored).idleItems
      const receiptVersion = record.version(stored.botId)
      const [entry, files, work, topics, recent, unanswered] = await Promise.all([
        relinked(sessionId, stored),
        readBotHomeFiles(fs, stored.folder),
        workNote(sessionId, message).catch(() => null),
        readTopics(stored.folder),
        recentChats(stored.botId, sessionId).catch(() => null),
        turnNote(sessionId, stored.botId, message, clientMessageId, recordedIdle).catch(() => null)
      ])
      update(sessionId, {
        memoryAtStart: fingerprint(files.memory),
        receiptAtStart: { memory: files.memory, topics, version: receiptVersion },
        topicsAtStart: botMemoryTopicsKey(topics),
        ...(entry.topics ? {} : { topics })
      })
      const home = botTurnHomeUpdate(entry, files, topics, receiptVersion, true)
      const skillsNow = skillsUpdate(entry)
      const rules = carriesBotFirstRunRules(message)
        ? await botTurnFirstRunRules(fs, firstRun, sessionId, entry, files.soul)
        : null
      const lists = recent && botTurnListsUpdate(entry.lists, recent, clientMessageId)
      const listKeys = lists ? { recentChats: botListKey(lists.next) } : undefined
      const idleKey = unanswered?.idleKey
      const botContextKeys =
        home.contextKeys || listKeys || idleKey
          ? { ...home.contextKeys, ...listKeys, ...(idleKey ? { idleItems: idleKey } : {}) }
          : undefined
      const isCurrent = () => {
        const current = given.get(sessionId)
        return (
          compactionGeneration(sessionId) === gen &&
          current?.launchedHomeKeys === stored.launchedHomeKeys &&
          current.lists === entry.lists
        )
      }
      const workNotes = [work, unanswered?.text].filter(Boolean)
      const updates = [...home.updates, skillsNow?.text, lists?.text].filter(Boolean)
      if (updates.length === 0 && !rules && workNotes.length === 0 && !unanswered) {
        return withOrcaRules(sessionId, entry, held, null)
      }
      return withOrcaRules(sessionId, entry, held, {
        text: [...(rules ? [rules] : []), ...updates, ...workNotes].join('\n\n'),
        ...(home.note ? { note: home.note } : {}),
        ...(botContextKeys ? { botContextKeys } : {}),
        uncertain: () => {
          if (lists && isCurrent()) {
            update(sessionId, { lists: lists.uncertain })
            return { recentChats: botListKey(lists.uncertain) }
          }
          return undefined
        },
        given: withNoteGiven(unanswered, () => {
          if (!isCurrent()) {
            return
          }
          update(sessionId, {
            ...home.given(),
            ...(lists ? { lists: lists.next } : {}),
            ...(skillsNow ? { skills: skillsNow.skills } : {}),
            ...(idleKey ? { idleItems: idleKey } : {})
          })
        })
      })
    },
    handedOver: (sessionId) =>
      markTurnActive(sessionId, { memoryAtStart: null, topicsAtStart: null, receiptAtStart: null }),
    turnRunning: (sessionId) => markTurnActive(sessionId),
    turnReplied: (sessionId, turnId, readItems) => {
      const entry = given.get(sessionId)
      const done = entry ? firstRun.turnReplied(entry.botId, sessionId, turnId, readItems) : null
      if (done) {
        firstRunEnd.track(sessionId, done)
      }
    },
    turnEnded: (sessionId, turnId, readItems, writeNote, _ended, saveKeys) => {
      const memory = { fs, chats, record, given, update, readTopics, compactionGeneration }
      const done = endBotTurnMemory(memory, sessionId, turnId, readItems, writeNote, saveKeys)
      if (done) {
        turnEnd.track(sessionId, done)
      }
    }
  }
}
