// A running bot chat hears of outside memory changes and receipts its own committed writes.
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { type BotMemoryTopics, readBotMemoryTopics } from '../soul-memory/bot-turn-memory-update'
import { botListKey, botTurnListsUpdate, unknownBotLists } from './bot-turn-lists'
import {
  type BotTurnCarried,
  carriedBotTurn,
  unrunBotTurn,
  withBotTurnCarried
} from './bot-turn-carried'
import type { BotTurnNotes } from './bot-turn-notes'
import { type BotTurnNoteRead, withNoteGiven } from '../items/bot-idle-items-note'
import {
  type BotTurnLinkedSkills,
  launchedLinkedSkills,
  linkedProjectsKey,
  linkedSkillsUpdate as skillsUpdate,
  NO_BOT_TURN_LINKED_SKILLS,
  relinkedSkills
} from '../skills/bot-turn-linked-skills'
import {
  type BotTurnSharedLessons,
  EMPTY_SHARED_LESSONS_KEY,
  launchedSharedLessonsUpdate,
  NO_BOT_TURN_SHARED_LESSONS,
  sharedLessonsTurnUpdate
} from '../lessons/bot-turn-shared-lessons'
import { withBotWorkerSkills } from '../skills/bot-worker-turn-skills'
import type { BotTurnContext, BotFirstRun, Held } from './bot-turn-context-types'
import type { StructuredAgentSessionTurnContextPlan as TurnPlan } from '../../native-chat/agent-session-wire/structured-agent-session-turn-context'
import {
  botLaunchedInstructions,
  resolvedBotTurnRules,
  withBotRulesUpdate
} from './bot-turn-rules-update'
import {
  type BotTurnGiven as Given,
  botTurnHomeUpdate,
  readBotTurnHomeFiles,
  clearedBotTurnFiles,
  createBotTurnEndWait,
  launchedBotTurnGiven,
  mergeBotTurnContextKeys,
  noteBotPromptUpdates,
  openedBotPrompt,
  rewoundBotTurnFiles,
  runningBotTurn
} from './bot-turn-given'
import { createAgentMailRuleNotes } from './agent-mail-rule-note'
import { NO_BOT_CHAT_JOURNAL } from './bot-turn-rows'
import { endBotTurnMemory } from '../soul-memory/bot-turn-end-memory'
import type { BotAgent } from '#shared/bot-types'
import type { AgentSessionBotContextKeys } from '#shared/agent-session/lifecycle/agent-session-record'
import type { ChatAppSource } from '#shared/connectors/chat-app-registry'
import type { BotRulesOwner } from './bot-preamble'
import { botTurnFirstRunRules, carriesBotFirstRunRules } from './bot-turn-first-run'
import type { BotHomeFilesystem } from '../workspaces/bot-home'
import { type BotMemoryRecord, createBotMemoryRecord } from '../soul-memory/bot-memory-record'

export type { BotTurnContext } from './bot-turn-context-types'

const NO_FIRST_RUN: BotFirstRun = { active: () => false, turnReplied: () => null }

function buildTurnExtraContextKeys(
  lists: ReturnType<typeof botTurnListsUpdate> | null,
  lessonsNow: ReturnType<typeof sharedLessonsTurnUpdate>
): AgentSessionBotContextKeys | undefined {
  if (!lists && !lessonsNow) {
    return undefined
  }
  return {
    ...(lists ? { recentChats: botListKey(lists.next) } : {}),
    ...(lessonsNow ? { sharedLessons: lessonsNow.sharedLessons } : {})
  }
}

function buildUncertainTurnUpdate(
  lists: ReturnType<typeof botTurnListsUpdate> | null,
  lessonsNow: ReturnType<typeof sharedLessonsTurnUpdate>,
  current: boolean
): { fields: Partial<Omit<Given, 'botId' | 'folder'>>; keys: AgentSessionBotContextKeys } | null {
  const activeLists = current ? lists : null
  if (!activeLists && !lessonsNow) {
    return null
  }
  return {
    fields: {
      ...(activeLists ? { lists: activeLists.uncertain } : {}),
      ...(lessonsNow ? { sharedLessons: null } : {})
    },
    keys: {
      ...(activeLists ? { recentChats: botListKey(activeLists.uncertain) } : {}),
      ...(lessonsNow ? { sharedLessons: '?' } : {})
    }
  }
}

function buildLaunchedInstructions(entry: Given | undefined) {
  if (!entry) {
    return null
  }
  const sharedLessonsKey =
    entry.launchedSharedLessons && entry.launchedSharedLessons !== EMPTY_SHARED_LESSONS_KEY
      ? entry.launchedSharedLessons
      : entry.sharedLessons === null
        ? '?'
        : undefined
  return {
    ...botLaunchedInstructions(entry.orcaRules),
    botContextKeys: {
      ...entry.launchedHomeKeys,
      ...(sharedLessonsKey ? { sharedLessons: sharedLessonsKey } : {})
    }
  }
}

type BotTurnRawPlanArgs = {
  sessionId: string
  id: string | undefined
  entry: Given
  home: ReturnType<typeof botTurnHomeUpdate>
  skillsNow: ReturnType<typeof skillsUpdate>
  lessonsNow: ReturnType<typeof sharedLessonsTurnUpdate>
  rules: string | null
  lists: ReturnType<typeof botTurnListsUpdate> | null
  work: string | null
  unanswered: Awaited<ReturnType<BotTurnNoteRead>>
  sameLaunch: () => boolean
  isCurrent: () => boolean
  carry: (sessionId: string, id: string | undefined, sent: Omit<BotTurnCarried, 'id'>) => void
  update: (sessionId: string, fields: Partial<Omit<Given, 'botId' | 'folder'>>) => void
}

function buildBotTurnRawPlan(args: BotTurnRawPlanArgs): TurnPlan | null {
  const {
    sessionId,
    id,
    entry,
    home,
    skillsNow,
    lessonsNow,
    rules,
    lists,
    work,
    unanswered,
    sameLaunch,
    isCurrent,
    carry,
    update
  } = args
  const keys = mergeBotTurnContextKeys(
    home.contextKeys,
    unanswered,
    buildTurnExtraContextKeys(lists, lessonsNow)
  )
  const text = [
    rules,
    ...home.updates,
    skillsNow?.text,
    lessonsNow?.text,
    lists?.text,
    work,
    unanswered?.text
  ]
  const said = text.filter(Boolean)
  if (said.length === 0 && !unanswered && !(entry.recovery && home.contextKeys)) {
    return null
  }
  const [soulNow] = home.updates
  return {
    text: said.join('\n\n'),
    ...(soulNow
      ? {
          standing: { text: soulNow, rest: said.filter((part) => part !== soulNow).join('\n\n') }
        }
      : {}),
    ...(home.note ? { note: home.note } : {}),
    ...(keys.botContextKeys ? { botContextKeys: keys.botContextKeys } : {}),
    uncertain: () => {
      noteBotPromptUpdates(entry, home.carried)
      const next = sameLaunch() ? buildUncertainTurnUpdate(lists, lessonsNow, isCurrent()) : null
      if (!next) {
        return undefined
      }
      update(sessionId, next.fields)
      return next.keys
    },
    given: withNoteGiven(unanswered, () => {
      // Even when stale: the receipt is written either way, and must be taken back with the send.
      carry(sessionId, id, carriedBotTurn(home, skillsNow, rules, unanswered, lessonsNow))
      noteBotPromptUpdates(entry, home.carried)
      if (!isCurrent()) {
        if (lessonsNow && sameLaunch()) {
          update(sessionId, { sharedLessons: null })
        }
        return
      }
      update(sessionId, {
        ...home.given(),
        ...(rules ? { firstRunRulesGiven: true } : {}),
        ...(lists ? { lists: lists.next } : {}),
        ...(skillsNow ? { skills: skillsNow.skills } : {}),
        ...(lessonsNow ? { sharedLessons: lessonsNow.sharedLessons } : {}),
        ...keys.noteKeys
      })
    })
  }
}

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
  currentBot: (botId: string, sessionId: string) => BotRulesOwner | null = () => null,
  turnEndWaitMs?: number,
  /** Current connected chat apps, so connection changes refresh an already-running chat on its next turn. */
  currentBotChatApps?: (botId: string, agent: BotAgent) => readonly ChatAppSource[] | null
): BotTurnContext {
  let sharedLessons: BotTurnSharedLessons = NO_BOT_TURN_SHARED_LESSONS
  const readTopics = (folder: string): Promise<BotMemoryTopics> => readBotMemoryTopics(fs, folder)
  // Per session, in memory: after a host restart, `launched` says what the relaunched agent read.
  const given = new Map<string, Given>()
  const compactions = new Map<string, number>()
  const mailRule = createAgentMailRuleNotes()
  /** What a chat compacted before its first launch here held, so its resend isn't called an edit. */
  const heldAtRest = new Map<string, AgentSessionBotContextKeys>()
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
  /** Remembers what a send gave, so `unrun` can take it back. */
  const carry = (
    sessionId: string,
    id: string | undefined,
    sent: Omit<BotTurnCarried, 'id'>
  ): void => {
    const entry = given.get(sessionId)
    if (entry && id !== undefined && Object.values(sent).some(Boolean)) {
      update(sessionId, { carried: withBotTurnCarried(entry.carried, { id, ...sent }) })
    }
  }
  const markTurnActive = (sessionId: string, extra?: Partial<Omit<Given, 'botId' | 'folder'>>) => {
    const entry = given.get(sessionId)
    if (entry) {
      update(sessionId, { ...extra, ...runningBotTurn(entry.turnEpoch + 1) })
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
  /** Orca's Tools and Rules, under the bot's current name and connected chat apps, go first. */
  const withOrcaRules = (
    sessionId: string,
    entry: Given,
    held: Held,
    plan: TurnPlan | null,
    id?: string
  ) =>
    withBotRulesUpdate(
      resolvedBotTurnRules(
        entry.orcaRules,
        entry.botId,
        currentBot(entry.botId, sessionId),
        currentBotChatApps
      ),
      held,
      plan,
      (orcaRules, sent) => {
        update(sessionId, { orcaRules })
        if (sent) {
          carry(sessionId, id, { orcaRules: true })
        }
      },
      entry.recovery?.rules
    )
  /** `personTurn`: the turn opens with a person's words, which the chat's lists and work ride with. */
  const planTurn = async (
    sessionId: string,
    message: AgentJournalMessageItem,
    held: Held,
    id: string | undefined,
    personTurn: boolean,
    context?: string
  ): Promise<TurnPlan | null> => {
    const stored = await storedAfterTurn(sessionId)
    if (!stored) {
      return null
    }
    const gen = compactionGeneration(sessionId)
    update(sessionId, rewoundBotTurnFiles(stored, held, context))
    const recorded = given.get(sessionId) ?? stored
    const receiptVersion = record.version(stored.botId)
    const noteId = personTurn ? id : undefined
    const [entry, files, topics, work, recent, unanswered, approvedLessons] = await Promise.all([
      relinked(sessionId, stored),
      readBotTurnHomeFiles(fs, stored.folder),
      readTopics(stored.folder),
      personTurn ? workNote(sessionId, message).catch(() => null) : null,
      personTurn ? recentChats(stored.botId, sessionId).catch(() => null) : null,
      turnNote(sessionId, stored.botId, message, noteId, recorded).catch(() => null),
      sharedLessons.listApprovedForBot(stored.botId).catch(() => null)
    ])
    const home = botTurnHomeUpdate(entry, files, topics, receiptVersion, personTurn)
    update(sessionId, home.atStart)
    const skillsNow = skillsUpdate(entry)
    const lessonsNow = sharedLessonsTurnUpdate(entry, approvedLessons, entry.orcaRules.cliCommand)
    const rules = carriesBotFirstRunRules(message)
      ? await botTurnFirstRunRules(fs, firstRun, sessionId, entry, files.soul ?? null)
      : null
    const lists = recent && botTurnListsUpdate(entry.lists, recent, id)
    const sameLaunch = () => given.get(sessionId)?.launchedHomeKeys === stored.launchedHomeKeys
    const isCurrent = () => {
      const current = given.get(sessionId)
      return (
        compactionGeneration(sessionId) === gen &&
        current?.launchedHomeKeys === stored.launchedHomeKeys &&
        current.lists === entry.lists
      )
    }
    const buildPlan = (includeLessons: boolean): TurnPlan | null => {
      const activeLessons = includeLessons ? lessonsNow : null
      const rawPlan = buildBotTurnRawPlan({
        sessionId,
        id,
        entry,
        home,
        skillsNow,
        lessonsNow: activeLessons,
        rules,
        lists,
        work,
        unanswered,
        sameLaunch,
        isCurrent,
        carry,
        update
      })
      const wrapped = withOrcaRules(sessionId, entry, held, rawPlan, id)
      return wrapped && activeLessons && activeLessons.sharedLessons !== EMPTY_SHARED_LESSONS_KEY
        ? { ...wrapped, withoutSharedLessons: () => buildPlan(false) }
        : wrapped
    }
    return buildPlan(true)
  }
  const chat: Omit<BotTurnContext, 'workerLaunched'> = {
    starting: mailRule.forget,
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
            linkedSkills.launchDisabledSkills?.(sessionId),
            linkedSkills.launchCodeWork?.(sessionId)
          ),
          orcaRules,
          prior: given.get(sessionId),
          resumed,
          // Compacted since: keys still on the record are ones whose clear failed to save.
          recordedKeys: heldAtRest.has(sessionId) ? undefined : recordedKeys,
          heldKeys: heldAtRest.get(sessionId)
        })
      )
      heldAtRest.delete(sessionId)
      // A resumed conversation keeps the memory/ it saw, so its first turn tells what changed since.
      // Otherwise what memory/ held at launch is what the agent can have read; a turn before this lands
      // takes it.
      if (!given.get(sessionId)?.topics) {
        void readTopics(folder).then((topics) => {
          if (given.get(sessionId)?.topics === null) {
            update(sessionId, { topics })
          }
        })
      }
    },
    linkedSkillsLaunched: (sessionId, section, delivered) =>
      update(sessionId, launchedLinkedSkills(section, delivered)),
    sharedLessonsLaunched: (sessionId, revision, delivered, failed = false) => {
      const entry = given.get(sessionId)
      if (entry) {
        update(sessionId, launchedSharedLessonsUpdate(entry, revision, delivered, failed))
      }
    },
    setSharedLessons: (next) => {
      sharedLessons = next
    },
    // A worker's report or an attachment starts turns too; outside changes to the bot's files and the
    // skills replacement must not wait for a person's words.
    launchedInstructions: (sessionId) => buildLaunchedInstructions(given.get(sessionId)),
    // A bot's opening has it.
    mailRule: (sessionId, ...mail) =>
      given.has(sessionId) ? null : mailRule.note(sessionId, ...mail),
    providerDisconnected: (sessionId) => {
      mailRule.forget(sessionId)
      update(sessionId, { lists: unknownBotLists() })
    },
    openedInstructions: (id, prompt) => update(id, openedBotPrompt(given.get(id), prompt)),
    compacted: (sessionId, held, liveContext) => {
      compactions.set(sessionId, (compactions.get(sessionId) ?? 0) + 1)
      mailRule.forget(sessionId)
      const entry = given.get(sessionId)
      if (entry) {
        update(sessionId, clearedBotTurnFiles(entry, liveContext))
      } else if (held) {
        heldAtRest.set(sessionId, held)
      }
    },
    compactionGeneration,
    unrun: (sessionId, id) => {
      mailRule.forget(sessionId)
      const entry = given.get(sessionId)
      const withdrawn = entry && unrunBotTurn(entry, id)
      if (!withdrawn) {
        return undefined
      }
      update(sessionId, withdrawn.fields)
      return withdrawn.context
    },
    launchUpdate: (sessionId, message, held, id, context) =>
      planTurn(sessionId, message, held, id, false, context),
    plan: (sessionId, message, held, id, context) =>
      planTurn(sessionId, message, held, id, true, context),
    handedOver: (sessionId) =>
      markTurnActive(sessionId, { memoryAtStart: null, topicsAtStart: null, receiptAtStart: null }),
    turnRunning: (sessionId) => markTurnActive(sessionId),
    turnReplied: (sessionId, turnId, readItems) => {
      const entry = given.get(sessionId)
      const done = entry?.firstRunRulesGiven
        ? firstRun.turnReplied(entry.botId, sessionId, turnId, readItems)
        : null
      if (done) {
        firstRunEnd.track(sessionId, done)
      }
    },
    turnEnded: (sessionId, turnId, readItems, writeNote, _ended, recordBotContextKeys) => {
      const done = endBotTurnMemory(
        { fs, chats, record, given, update, readTopics, compactionGeneration },
        sessionId,
        turnId,
        readItems,
        writeNote,
        recordBotContextKeys
      )
      if (done) {
        turnEnd.track(sessionId, done)
      }
    }
  }
  return withBotWorkerSkills(chat, linkedSkills)
}
