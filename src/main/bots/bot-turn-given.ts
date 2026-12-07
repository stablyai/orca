// What a bot chat's agent was given, as far as Orca knows: per session, in memory.
import type { BotMemoryTopics } from './bot-turn-memory-update'
import {
  botMemoryKnown,
  botOwnerUpdateText,
  botTurnFingerprint as fingerprint
} from './bot-turn-memory-update'
import type { BotTurnSkills } from './bot-turn-linked-skills'
import type { BotTurnMemorySnapshot } from './bot-turn-memory-receipt'
import type { BotHomeFiles } from './bot-preamble'
import {
  botLaunchedTurnRules,
  type BotLaunchedRules,
  type BotTurnRules
} from './bot-turn-rules-update'

/** Null: the agent's copy is unknown, so the next turn sends the file. */
export type BotTurnGiven = BotTurnSkills & {
  folder: string
  soul: string | null
  memory: string | null
  /** OWNER.md as the agent has it; null: unknown, so the next turn sends it, even when it is gone. */
  owner: string | null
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

const NO_OWNER_FILE = fingerprint(null)
// Most owners keep no OWNER.md, so a resume leaves it unknown only for a chat that had one.
const resumedOwner = (prior: BotTurnGiven | undefined): string | null =>
  prior === undefined || prior.owner === NO_OWNER_FILE ? NO_OWNER_FILE : null

/** What a launch gave its agent: the files when `delivered`, and nothing yet of memory/ or turns. */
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
  return {
    botId: launch.botId,
    folder: launch.folder,
    soul: delivered ? fingerprint(files.soul) : null,
    memory: delivered ? fingerprint(files.memory) : null,
    owner: delivered ? fingerprint(files.owner ?? null) : resumedOwner(prior),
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

/** What a chat holding OWNER.md as `had` is told of the file now (null: nothing new), and what it
 *  holds once it took that. */
export function botOwnerUpdate(
  had: string | null,
  owner: string | null | undefined
): { owner: string; text: string | null } {
  const now = fingerprint(owner ?? null)
  return { owner: now, text: now === had ? null : botOwnerUpdateText(owner) }
}
