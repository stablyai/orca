// What a bot chat's agent was given, as far as Orca knows: per session, in memory.
import type { BotMemoryTopics } from './bot-turn-memory-update'
import { botMemoryKnown, botTurnFingerprint as fingerprint } from './bot-turn-memory-update'
import type { BotTurnSkills } from './bot-turn-linked-skills'
import type { BotTurnMemorySnapshot } from './bot-turn-memory-receipt'
import type { BotHomeFiles } from './bot-preamble'
import type {
  AgentJournalMessageItem,
  AgentJournalRenderItem
} from '../../shared/agent-session/journal/agent-session-journal-types'
import { isCompactionRow } from './bot-turn-rows'
import {
  botLaunchedInstructions,
  botLaunchedTurnRules,
  type BotLaunchedRules,
  type BotTurnRules
} from './bot-turn-rules-update'

/** Null: the agent's copy is unknown, so the next turn sends the file. */
export type BotTurnGiven = BotTurnSkills & {
  folder: string
  soul: string | null
  memory: string | null
  /** What the agent knows of MEMORY.md (`botMemoryKnown`), so a change sends only its lines; null:
   *  unknown. */
  memoryText: string | null
  /** The files as the chat last had them. A resume into another context leaves `soul` and `memory`
   *  unknown, so it sends both; this only tells which of them changed. */
  lastHad: { soul: string | null; memory: string | null }
  /** memory/ as the agent has seen it; null: unknown, so the next turn takes it as seen. */
  topics: BotMemoryTopics | null
  /** memory/ when the running turn started (its key); null: unchecked. */
  topicsAtStart: string | null
  /** The other chats' section the agent was given (its key); null: none yet. */
  recentChats: string | null
  /** The record's version when `memory` was set: a change since by another writer is outside. */
  memoryRecord: number
  /** MEMORY.md when the running turn started; null: unchecked, so nothing it holds is the turn's. */
  memoryAtStart: string | null
  receiptAtStart: BotTurnMemorySnapshot | null
  /** The journal read through at the last turn end; null before the first. */
  scannedThrough: number | null
  /** Orca's Tools and Rules: the host's now, and what the agent holds. */
  orcaRules: BotTurnRules
  /** What a resume's prompt carried, which the chat has instead if its agent opens a new
   *  conversation; null once the open is known. */
  launchGave: Pick<BotTurnGiven, 'soul' | 'memory' | 'memoryText' | 'memoryRecord'> | null
}

/** A compaction may have taken what the chat's turns gave the context (the files and the other
 *  chats' section), so the next turn sends them again; its prompt stays. */
function compacted(entry: BotTurnGiven): Partial<BotTurnGiven> {
  return {
    soul: null,
    memory: null,
    memoryText: null,
    recentChats: null,
    lastHad: {
      soul: entry.soul ?? entry.lastHad.soul,
      memory: entry.memory ?? entry.lastHad.memory
    }
  }
}

/** What the chat has after its agent opened, after a turn, or once a message starts one. */
export const givenAfter = {
  /** A new conversation has what the launch's prompt carried, and nothing of the turns before.
   *  Gives what the open records (`botLaunchedInstructions`). */
  opened: (
    entry: BotTurnGiven | undefined,
    created: boolean,
    sessionId: string,
    update: (sessionId: string, fields: Partial<Omit<BotTurnGiven, 'botId' | 'folder'>>) => void
  ): { key: string; rebuilt: boolean } | null => {
    if (!entry) {
      return null
    }
    const launch = created && entry.launchGave
    update(
      sessionId,
      launch ? { ...launch, recentChats: null, launchGave: null } : { launchGave: null }
    )
    return botLaunchedInstructions(entry.orcaRules)
  },
  /** An ended turn's own rows (from its opener on) show its agent compacted the conversation. */
  turn: (entry: BotTurnGiven, rows: readonly AgentJournalRenderItem[]): Partial<BotTurnGiven> =>
    rows.some(({ body }) => isCompactionRow(body)) ? compacted(entry) : {},
  /** A person's message, or command, started a turn; a /compact is a compaction. */
  handedOver: (
    entry: BotTurnGiven | undefined,
    message: Pick<AgentJournalMessageItem, 'command'>
  ): Partial<BotTurnGiven> => ({
    memoryAtStart: null,
    topicsAtStart: null,
    receiptAtStart: null,
    ...(entry && message.command?.name === 'compact' ? compacted(entry) : {})
  })
}

/** What a launch gave its agent: the files when `delivered`, and nothing yet of memory/ or turns. A
 *  resume keeps what the chat's turns gave it while its rules receipt is the one this host last knew:
 *  a /clear, a rewind or an agent switch drops that receipt, and with it this. */
export function launchedBotTurnGiven(launch: {
  botId: string
  folder: string
  files: BotHomeFiles
  delivered: boolean
  memoryRecord: number
  skillProjects: string | null
  orcaRules: BotLaunchedRules
  /** What the session's launch before this one left. */
  prior: BotTurnGiven | undefined
}): BotTurnGiven {
  const { files, delivered, prior } = launch
  const { recorded } = launch.orcaRules
  const kept =
    !delivered && recorded !== null && prior?.orcaRules.recorded === recorded ? prior : null
  const gave = {
    soul: fingerprint(files.soul),
    memory: fingerprint(files.memory),
    memoryText: botMemoryKnown(null, files.memory),
    memoryRecord: launch.memoryRecord
  }
  return {
    botId: launch.botId,
    folder: launch.folder,
    soul: delivered ? gave.soul : (kept?.soul ?? null),
    memory: delivered ? gave.memory : (kept?.memory ?? null),
    memoryText: delivered ? gave.memoryText : (kept?.memoryText ?? null),
    lastHad: {
      soul: prior?.soul ?? prior?.lastHad.soul ?? null,
      memory: prior?.memory ?? prior?.lastHad.memory ?? null
    },
    topics: null,
    topicsAtStart: null,
    recentChats: kept?.recentChats ?? null,
    memoryRecord: kept?.memoryRecord ?? launch.memoryRecord,
    memoryAtStart: null,
    receiptAtStart: null,
    scannedThrough: null,
    skillsNow: null,
    skills: fingerprint(null),
    skillProjects: launch.skillProjects,
    orcaRules: botLaunchedTurnRules(launch.orcaRules),
    launchGave: delivered ? null : gave
  }
}
