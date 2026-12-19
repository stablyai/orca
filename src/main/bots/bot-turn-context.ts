// A running bot chat hears of outside memory changes and receipts its own committed writes.
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import {
  type BotMemoryTopics,
  botTurnFingerprint as fingerprint,
  readBotMemoryTopics
} from './bot-turn-memory-update'
import type { BotRecentChatsSection } from './bot-recent-chats'
import { type BotTurnNoteRead, withNoteGiven } from './bot-active-work'
import {
  type BotTurnLinkedSkills,
  linkedSkillsUpdate as skillsUpdate,
  NO_BOT_TURN_LINKED_SKILLS,
  relinkedSkills
} from './bot-turn-linked-skills'
import type { BotTurnContext, BotFirstRun, Held } from './bot-turn-context-types'
import {
  type BotTurnGiven as Given,
  botTurnHomeUpdate,
  createBotTurnEndWait,
  rewoundBotTurnFiles
} from './bot-turn-given'
import { NO_BOT_CHAT_JOURNAL } from './bot-turn-rows'
import { readBotHomeFiles, type BotRulesOwner } from './bot-preamble'
import { botTurnFirstRunRules, carriesBotFirstRunRules } from './bot-turn-first-run'
import type { BotHomeFilesystem } from './bot-home'
import { type BotMemoryRecord, createBotMemoryRecord } from './bot-memory-record'
import { botNativeMemoryOn } from '../../shared/bot-types'
import type { StructuredAgentSessionTurnContextPlan as BotTurnPlan } from '../native-chat/agent-session-wire/structured-agent-session-turn-context'
import {
  activateBotTurn,
  botTurnMemoryStartFields,
  compactBotTurn,
  launchBotTurn,
  launchedBotInstructions,
  noteContextKeys,
  reconcileBotOrcaRules,
  startBotTurnMemory,
  trackBotTurnEnd,
  trackBotTurnReplied
} from './bot-turn-context-memory'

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
  /** What the bot's other chats did lately, as this turn's message may hear of it. */
  recentChats: (
    botId: string,
    sessionId: string
  ) => Promise<BotRecentChatsSection | null> = async () => null,
  /** Idle work for this chat and, outside automation runs, its owner-question reminders. */
  unansweredQuestionNote: BotTurnNoteRead = async () => null,
  currentBot: (botId: string) => BotRulesOwner | null = () => null,
  turnEndWaitMs?: number
): BotTurnContext {
  const liveNativeMemoryOn = (botId: string): boolean => botNativeMemoryOn(currentBot(botId))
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
  /** A project linked or unlinked since launch makes the list the agent should have now. */
  const relinked = async (sessionId: string, entry: Given): Promise<Given> => {
    const next = await relinkedSkills(linkedSkills, sessionId, entry)
    if (next) {
      update(sessionId, next)
    }
    return given.get(sessionId) ?? entry
  }
  const reconcileRules = (
    sessionId: string,
    entry: Pick<Given, 'botId' | 'orcaRules'>,
    held: Held,
    plan: BotTurnPlan | null,
    effectiveNativeOn: boolean
  ) => reconcileBotOrcaRules(currentBot, update, sessionId, entry, held, plan, effectiveNativeOn)
  return {
    launched: (
      sessionId,
      botId,
      folder,
      files,
      delivered,
      orcaRules,
      resumed,
      recordedKeys,
      nativeMemoryOn
    ) =>
      launchBotTurn(
        {
          sessionId,
          botId,
          folder,
          files,
          delivered,
          orcaRules,
          resumed,
          recordedKeys,
          nativeMemoryOn
        },
        {
          liveNativeMemoryOn,
          clearPendingEnds: (id) => {
            turnEnd.clear(id)
            firstRunEnd.clear(id)
          },
          record,
          given,
          update,
          linkedSkills,
          readTopics
        }
      ),
    linkedSkillsLaunched: (sessionId, section, delivered) =>
      update(sessionId, { skillsNow: section, skills: delivered ? fingerprint(section) : null }),
    // A worker's report or an attachment starts turns too; outside changes to the bot's files and the
    // skills replacement must not wait for a person's words.
    launchedInstructions: (sessionId) => launchedBotInstructions(given, sessionId),
    compacted: (sessionId) => compactBotTurn(given, update, compactions, sessionId),
    compactionGeneration,
    launchUpdate: async (sessionId, message, held) => {
      const stored = await storedAfterTurn(sessionId)
      if (!stored) {
        return null
      }
      const gen = compactions.get(sessionId) ?? 0
      update(sessionId, rewoundBotTurnFiles(stored, held))
      const recorded = given.get(sessionId) ?? stored
      const nativeOn = liveNativeMemoryOn(stored.botId)
      const receiptVersion = nativeOn ? record.version(stored.botId) : 0
      const [entry, files, topics, unanswered] = await Promise.all([
        relinked(sessionId, stored),
        readBotHomeFiles(fs, stored.folder, { readMemory: nativeOn }),
        nativeOn ? readTopics(stored.folder) : Promise.resolve<BotMemoryTopics>(new Map()),
        unansweredQuestionNote(sessionId, stored.botId, message, undefined, recorded).catch(
          () => null
        )
      ])
      const effectiveNativeOn = nativeOn && liveNativeMemoryOn(stored.botId)
      startBotTurnMemory(
        effectiveNativeOn,
        stored.nativeMemoryOn,
        record,
        stored.botId,
        files.memory
      )
      update(
        sessionId,
        botTurnMemoryStartFields(effectiveNativeOn, files, topics, receiptVersion, entry)
      )
      const home = botTurnHomeUpdate(entry, files, topics, receiptVersion, false, effectiveNativeOn)
      const rules = carriesBotFirstRunRules(message)
        ? await botTurnFirstRunRules(fs, firstRun, sessionId, entry, files.soul)
        : null
      const skillsNow = skillsUpdate(entry)
      const text = [rules, ...home.updates, skillsNow?.text, unanswered?.text].filter(Boolean)
      const noteKeys = noteContextKeys(unanswered)
      const botContextKeys =
        home.contextKeys || Object.keys(noteKeys).length > 0
          ? { ...home.contextKeys, ...noteKeys }
          : undefined
      const taken = withNoteGiven(unanswered, () => {
        if ((compactions.get(sessionId) ?? 0) !== gen) {
          return
        }
        update(sessionId, {
          ...home.given(),
          ...(rules ? { firstRunRulesGiven: true } : {}),
          ...(skillsNow ? { skills: skillsNow.skills } : {}),
          ...noteKeys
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
      return reconcileRules(sessionId, entry, held, plan, effectiveNativeOn)
    },
    plan: async (sessionId, message, held, clientMessageId) => {
      const stored = await storedAfterTurn(sessionId)
      if (!stored) {
        return null
      }
      const gen = compactions.get(sessionId) ?? 0
      update(sessionId, rewoundBotTurnFiles(stored, held))
      const recorded = given.get(sessionId) ?? stored
      const nativeOn = liveNativeMemoryOn(stored.botId)
      const receiptVersion = nativeOn ? record.version(stored.botId) : 0
      const [entry, files, work, topics, recent, unanswered] = await Promise.all([
        relinked(sessionId, stored),
        readBotHomeFiles(fs, stored.folder, { readMemory: nativeOn }),
        workNote(sessionId, message).catch(() => null),
        nativeOn ? readTopics(stored.folder) : Promise.resolve<BotMemoryTopics>(new Map()),
        recentChats(stored.botId, sessionId).catch(() => null),
        unansweredQuestionNote(sessionId, stored.botId, message, clientMessageId, recorded).catch(
          () => null
        )
      ])
      const effectiveNativeOn = nativeOn && liveNativeMemoryOn(stored.botId)
      startBotTurnMemory(
        effectiveNativeOn,
        stored.nativeMemoryOn,
        record,
        stored.botId,
        files.memory
      )
      update(
        sessionId,
        botTurnMemoryStartFields(effectiveNativeOn, files, topics, receiptVersion, entry)
      )
      const home = botTurnHomeUpdate(entry, files, topics, receiptVersion, true, effectiveNativeOn)
      const skillsNow = skillsUpdate(entry)
      const rules = carriesBotFirstRunRules(message)
        ? await botTurnFirstRunRules(fs, firstRun, sessionId, entry, files.soul)
        : null
      const recentKey = recent ? fingerprint(recent.key) : null
      const others = recent && recentKey !== entry.recentChats ? recent.text : null
      const nextRecent =
        recentKey && recentKey !== entry.recentChats ? { recentChats: recentKey } : undefined
      const noteKeys = noteContextKeys(unanswered)
      const botContextKeys =
        home.contextKeys || nextRecent || Object.keys(noteKeys).length > 0
          ? { ...home.contextKeys, ...nextRecent, ...noteKeys }
          : undefined
      const workNotes = [work, unanswered?.text].filter(Boolean)
      const updates = [...home.updates, skillsNow?.text, others].filter(Boolean)
      if (updates.length === 0 && !rules && workNotes.length === 0 && !unanswered) {
        return reconcileRules(sessionId, entry, held, null, effectiveNativeOn)
      }
      return reconcileRules(
        sessionId,
        entry,
        held,
        {
          text: [...(rules ? [rules] : []), ...updates, ...workNotes].join('\n\n'),
          ...(home.note ? { note: home.note } : {}),
          ...(botContextKeys ? { botContextKeys } : {}),
          given: withNoteGiven(unanswered, () => {
            if ((compactions.get(sessionId) ?? 0) !== gen) {
              return
            }
            update(sessionId, {
              ...home.given(),
              ...(rules ? { firstRunRulesGiven: true } : {}),
              ...(recentKey ? { recentChats: recentKey } : {}),
              ...(skillsNow ? { skills: skillsNow.skills } : {}),
              ...noteKeys
            })
          })
        },
        effectiveNativeOn
      )
    },
    handedOver: (sessionId) =>
      activateBotTurn(given, update, sessionId, {
        memoryAtStart: null,
        topicsAtStart: null,
        receiptAtStart: null
      }),
    turnRunning: (sessionId) => activateBotTurn(given, update, sessionId),
    turnReplied: (sessionId, turnId, readItems) =>
      trackBotTurnReplied(firstRun, given, firstRunEnd.track, sessionId, turnId, readItems),
    turnEnded: (sessionId, turnId, readItems, writeNote, _ended, recordBotContextKeys) =>
      trackBotTurnEnd(
        { fs, chats, record, given, update, readTopics, compactionGeneration },
        liveNativeMemoryOn,
        turnEnd.track,
        sessionId,
        turnId,
        readItems,
        writeNote,
        recordBotContextKeys
      )
  }
}
