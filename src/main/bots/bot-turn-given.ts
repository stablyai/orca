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
      launch
        ? { ...launch, recentChats: null, topics: null, launchGave: null }
        : { launchGave: null }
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

/** What a launch gave its agent: the files when `delivered`, memory/ as the session's agent last saw
 *  it when `resumed` (so a topic edited while it was stopped is told), and nothing yet of turns. A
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
  /** It carries on the earlier conversation; a fresh one (/clear, a provider switch, a portable
   *  rewind) has seen none of memory/. */
  resumed: boolean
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
    topics: launch.resumed ? (prior?.topics ?? null) : null,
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
  const drop = (sessionId: string, done: Promise<unknown>): void => {
    if (ending.get(sessionId) === done) {
      ending.delete(sessionId)
    }
  }
  return {
    track: (sessionId: string, done: Promise<unknown>): void => {
      ending.set(sessionId, done)
      void done.finally(() => drop(sessionId, done))
    },
    clear: (sessionId: string): boolean => ending.delete(sessionId),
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
