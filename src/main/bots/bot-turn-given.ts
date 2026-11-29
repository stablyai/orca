// What a bot chat's agent was given, as far as Orca knows: per session, in memory.
import type { AgentJournalItemBody } from '../../shared/agent-session/journal/agent-session-journal-types'
import { isEmptyBotMemoryChange, type BotMemoryChange } from '../../shared/bot-memory-lines'
import type { BotMemoryTopics } from './bot-turn-memory-update'
import { botMemoryKnown, botTurnFingerprint as fingerprint } from './bot-turn-memory-update'
import type { BotTurnSkills } from './bot-turn-linked-skills'
import type { BotTurnMemorySnapshot } from './bot-turn-memory-receipt'
import type { BotHomeFiles } from './bot-preamble'
import type { BotMemoryRecord } from './bot-memory-record'
import {
  botLaunchedTurnRules,
  type BotLaunchedRules,
  type BotTurnRules
} from './bot-turn-rules-update'
import { turnWroteHomeFile } from './bot-turn-source'

/** Null: the agent's copy is unknown, so the next turn sends the file. */
export type BotTurnGiven = BotTurnSkills & {
  folder: string
  launchDirectory?: string
  soul: string | null
  memory: string | null
  /** What the agent knows of MEMORY.md (`botMemoryKnown`), so a change sends only its lines; null:
   *  unknown. */
  memoryText: string | null
  /** The files as the chat last had them. A resume leaves `soul` and `memory` unknown, so it sends
   *  both; this only tells which of them changed. */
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
}

/** What a launch gave its agent: the files when `delivered`, and nothing yet of memory/ or turns. */
export function launchedBotTurnGiven(launch: {
  botId: string
  folder: string
  launchDirectory?: string
  files: BotHomeFiles
  delivered: boolean
  memoryRecord: number
  skillProjects: string | null
  orcaRules: BotLaunchedRules
  /** What the session's launch before this one left. */
  prior: BotTurnGiven | undefined
}): BotTurnGiven {
  const { files, delivered, prior } = launch
  return {
    botId: launch.botId,
    folder: launch.folder,
    ...(launch.launchDirectory ? { launchDirectory: launch.launchDirectory } : {}),
    soul: delivered ? fingerprint(files.soul) : null,
    memory: delivered ? fingerprint(files.memory) : null,
    memoryText: delivered ? botMemoryKnown(null, files.memory) : null,
    lastHad: {
      soul: prior?.soul ?? prior?.lastHad.soul ?? null,
      memory: prior?.memory ?? prior?.lastHad.memory ?? null
    },
    topics: null,
    topicsAtStart: null,
    recentChats: null,
    memoryRecord: launch.memoryRecord,
    memoryAtStart: null,
    receiptAtStart: null,
    scannedThrough: null,
    skillsNow: null,
    skills: fingerprint(null),
    skillProjects: launch.skillProjects,
    orcaRules: botLaunchedTurnRules(launch.orcaRules)
  }
}

export async function turnEndedBotTurnGivenUpdate(input: {
  sessionId: string
  entry: BotTurnGiven
  current: () => BotTurnGiven
  since: number | null
  scanned: number
  turn: readonly { body: AgentJournalItemBody }[]
  soul: string | null
  memoryAtStart: string | null
  tagged: { text: string; kept: BotMemoryChange }
  edited: boolean
  alone: () => Promise<boolean>
  record: Pick<BotMemoryRecord, 'changedBesides' | 'version'>
}): Promise<Partial<Omit<BotTurnGiven, 'botId' | 'folder'>>> {
  const {
    entry,
    current,
    since,
    scanned,
    turn,
    soul,
    memoryAtStart,
    tagged,
    edited,
    alone,
    record
  } = input
  const soulWritten = await turnWroteHomeFile(
    since,
    turn,
    'SOUL.md',
    entry.folder,
    entry.launchDirectory
  )
  const memory = fingerprint(tagged.text)
  const changed =
    memoryAtStart !== null &&
    memory !== memoryAtStart &&
    isEmptyBotMemoryChange(tagged.kept) &&
    edited
  const isAlone = changed && (await alone())
  const now = current()
  const ownMemory =
    isAlone &&
    now.memory !== null &&
    memoryAtStart === now.memory &&
    !record.changedBesides(entry.botId, input.sessionId, now.memoryRecord)
  return {
    scannedThrough: scanned,
    ...(soulWritten ? { soul: fingerprint(soul) } : {}),
    ...(ownMemory
      ? {
          memory,
          memoryText: botMemoryKnown(now.memoryText, tagged.text),
          memoryRecord: record.version(entry.botId)
        }
      : {})
  }
}
