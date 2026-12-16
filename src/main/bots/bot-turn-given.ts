// What a bot chat's agent was given, as far as Orca knows: per session, in memory.
import { botContextNoteBody, type BotContextChange } from '../../shared/bots/bot-context-note'
import type { BotMemoryTopics } from './bot-turn-memory-update'
import {
  botMemoryKnown,
  botMemoryTopicsUpdateText,
  botMemoryUpdateText,
  botSoulUpdateText,
  botTurnFingerprint as fingerprint
} from './bot-turn-memory-update'
import type { BotTurnSkills } from './bot-turn-linked-skills'
import type { BotTurnMemorySnapshot } from './bot-turn-memory-receipt'
import type { BotHomeFiles } from './bot-preamble'
import type { Held } from './bot-turn-context-types'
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
  /** The provider conversation the launch carried on (its last handle); null: a fresh one or
   *  unknown. A resume of the same conversation keeps what its earlier turns gave. */
  thread?: string | null
  /** The newest compaction row (its journal sequence) whose effect on the files is already applied,
   *  so a turn end that reads it again does not drop the files the agent was given since. */
  compactedThrough?: number | null
  /** Counts each time the files' copies were made unknown (a compaction applied, or a turn end that
   *  could not read whether one happened), so a turn planned before it doesn't mark them known. */
  filesDropped?: number
}

/** What a launch gave its agent: the files when `delivered`, memory/ as the session's agent last saw
 *  it when `resumed` (so a topic edited while it was stopped is told), and nothing yet of turns. */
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
  /** It carries on the earlier conversation; a fresh one (/clear, a provider switch, a portable
   *  rewind) has seen none of memory/. */
  resumed: boolean
  /** The provider conversation it carries on, when resumed. */
  thread?: string | null
  /** The earlier launch's turn end is still running: a compaction it has yet to apply may have
   *  dropped what its turns gave. */
  endPending?: boolean
}): BotTurnGiven {
  const { files, delivered, prior } = launch
  const thread = launch.thread ?? null
  // A resume in this host of the conversation the earlier launch ran still holds what its turns
  // gave, so an unchanged file is not sent again. A restart, an unknown copy, another conversation,
  // a compaction since (which makes the copy unknown), a turn end still running (which may yet
  // apply one) or a record that no longer vouches for the context (a rewind or /clear drops its
  // receipt) sends it.
  const kept =
    !delivered &&
    launch.resumed &&
    launch.orcaRules.recorded !== null &&
    !launch.endPending &&
    prior !== undefined &&
    prior.soul !== null &&
    prior.memory !== null &&
    (prior.thread == null || thread === null || prior.thread === thread)
      ? prior
      : null
  return {
    botId: launch.botId,
    folder: launch.folder,
    soul: delivered ? fingerprint(files.soul) : (kept?.soul ?? null),
    memory: delivered ? fingerprint(files.memory) : (kept?.memory ?? null),
    memoryText: delivered ? botMemoryKnown(null, files.memory) : (kept?.memoryText ?? null),
    lastHad: {
      soul: prior?.soul ?? prior?.lastHad.soul ?? null,
      memory: prior?.memory ?? prior?.lastHad.memory ?? null
    },
    topics: launch.resumed ? (prior?.topics ?? null) : null,
    topicsAtStart: null,
    recentChats: null,
    memoryRecord: kept ? kept.memoryRecord : launch.memoryRecord,
    memoryAtStart: null,
    receiptAtStart: null,
    scannedThrough: null,
    skillsNow: null,
    skills: fingerprint(null),
    skillProjects: launch.skillProjects,
    orcaRules: botLaunchedTurnRules(launch.orcaRules),
    thread: thread ?? kept?.thread ?? null,
    compactedThrough: prior?.compactedThrough ?? null,
    filesDropped: prior?.filesDropped ?? 0
  }
}

/** A compaction replaced the conversation's history with a summary, which may have dropped
 *  SOUL.md and MEMORY.md as earlier turns carried them: the agent's copy turns unknown, so the next
 *  turn sends both once; the row still names only a file that changed since the chat last had it. */
export function compactedBotTurnFiles(entry: BotTurnGiven): Partial<BotTurnGiven> {
  return {
    soul: null,
    memory: null,
    memoryText: null,
    lastHad: {
      soul: entry.soul ?? entry.lastHad.soul,
      memory: entry.memory ?? entry.lastHad.memory
    },
    filesDropped: (entry.filesDropped ?? 0) + 1
  }
}

/** What a taken turn gave of the home files. Copies dropped after the turn was planned (a turn end
 *  slower than its wait applied a compaction, or failed to read whether there was one) leave the
 *  files unknown, so the next turn sends them; the handled-compaction mark stays, so a retried
 *  memory step does not drop them again. */
export function homeGivenSince(
  planned: Pick<BotTurnGiven, 'filesDropped'>,
  now: Pick<BotTurnGiven, 'filesDropped'> | undefined,
  fields: Partial<BotTurnGiven>
): Partial<BotTurnGiven> {
  if ((now?.filesDropped ?? 0) === (planned.filesDropped ?? 0)) {
    return fields
  }
  const { soul: _soul, memory: _memory, memoryText: _memoryText, ...rest } = fields
  return rest
}

/** A rewind in place (Codex) drops the record's rules receipt (`held` null) without a relaunch. The
 *  rewound context may predate SOUL.md and MEMORY.md as its cut turns carried them, so the agent's
 *  copy turns unknown and the next turn sends both; the row still names only a file that changed
 *  since the chat last had it. */
export function rewoundBotTurnFiles(entry: BotTurnGiven, held: Held): Partial<BotTurnGiven> {
  if (held !== null || entry.orcaRules.recorded === null) {
    return {}
  }
  return {
    soul: null,
    memory: null,
    memoryText: null,
    lastHad: {
      soul: entry.soul ?? entry.lastHad.soul,
      memory: entry.memory ?? entry.lastHad.memory
    }
  }
}

/** SOUL.md, MEMORY.md and memory/ as a turn of any kind sends them: each that differs from what the
 *  agent is known to hold (an unknown copy goes whole), the row naming only a file that differs from
 *  what the chat last had, and what the agent holds once the turn is taken. `memoryRecord` is the
 *  record's version from before the files were read, so a write landing during the read stays
 *  another writer's. */
export function botTurnHomeUpdate(
  entry: BotTurnGiven,
  files: BotHomeFiles,
  topics: BotMemoryTopics,
  memoryRecord: number,
  personTurn: boolean
) {
  const soul = fingerprint(files.soul)
  const memory = fingerprint(files.memory)
  const memoryNow =
    memory !== entry.memory ? botMemoryUpdateText(entry.memoryText, files.memory) : null
  const topicsNow = entry.topics ? botMemoryTopicsUpdateText(entry.topics, topics) : null
  const soulNow = soul !== entry.soul ? botSoulUpdateText(files.soul, personTurn) : null
  // The row names only a file that differs from what the chat last had, not a resume's resend.
  const hadSoul = entry.soul ?? entry.lastHad.soul
  const hadMemory = entry.memory ?? entry.lastHad.memory
  const changed: BotContextChange[] = [
    ...(soul !== hadSoul ? ['soul' as const] : []),
    ...((memoryNow && memory !== hadMemory) || topicsNow ? ['memory' as const] : [])
  ]
  return {
    updates: [soulNow, memoryNow, topicsNow],
    note: changed.length > 0 ? botContextNoteBody({ botId: entry.botId, changed }) : null,
    given: () => ({
      soul,
      memory,
      memoryText: botMemoryKnown(entry.memoryText, files.memory),
      memoryRecord,
      topics
    })
  }
}

/** Waits briefly (default 2s) for an in-flight `turnEnded` before reading home files. */
export function createBotTurnEndWait<T>(given: ReadonlyMap<string, T>, waitMs = 2_000) {
  const ending = new Map<string, Promise<unknown>>()
  /** Every turn end not settled yet, even one a turn stopped waiting for. */
  const running = new Map<string, Promise<unknown>>()
  const drop = (sessionId: string, done: Promise<unknown>): void => {
    if (ending.get(sessionId) === done) {
      ending.delete(sessionId)
    }
  }
  return {
    track: (sessionId: string, done: Promise<unknown>): void => {
      ending.set(sessionId, done)
      running.set(sessionId, done)
      void done.finally(() => {
        drop(sessionId, done)
        if (running.get(sessionId) === done) {
          running.delete(sessionId)
        }
      })
    },
    clear: (sessionId: string): boolean => ending.delete(sessionId),
    pending: (sessionId: string): boolean => running.has(sessionId),
    stored: async (sessionId: string): Promise<T | undefined> => {
      const pending = given.has(sessionId) ? ending.get(sessionId) : undefined
      if (pending) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => {
            drop(sessionId, pending)
            resolve()
          }, waitMs)
          timer.unref?.()
          void pending.finally(() => {
            clearTimeout(timer)
            resolve()
          })
        })
      }
      return given.get(sessionId)
    }
  }
}
