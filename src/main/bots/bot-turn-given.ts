// What a bot chat's agent was given, as far as Orca knows: per session, in memory.
import type { AgentSessionBotContextKeys } from '../../shared/agent-session/lifecycle/agent-session-record'
import { botContextNoteBody, type BotContextChange } from '../../shared/bots/bot-context-note'
import { NOTHING_LIVE_KEY } from './bot-active-work'
import type { BotRecentChatsSection } from './bot-recent-chats'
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
  /** The files as the chat last had them, so a post-compaction or post-rewind resend names only a
   *  file that actually changed. */
  lastHad: { soul: string | null; memory: string | null }
  /** Home file keys rendered into this launch's prompt, persisted when a fresh or rebuilt open confirms. */
  launchedHomeKeys: { soul: string; memory: string }
  /** memory/ as the agent has seen it; null: unknown, so the next turn takes it as seen. */
  topics: BotMemoryTopics | null
  /** memory/ when the running turn started (its key); null: unchecked. */
  topicsAtStart: string | null
  /** The other chats' section the agent was given (its key); null: none yet. */
  recentChats: string | null
  /** The live-work section the agent was given (its key); null: none yet. */
  activeWork: string | null
  /** Persisted idle-item memo (`JSON.stringify([[number, lastEventId], ...])`); null: none yet. */
  idleItems: string | null
  /** Persisted Needs-you note key for this chat; null: none yet. */
  needsYou: string | null
  /** Persisted person-turn count for the unanswered-question reminder; null: none yet. */
  personTurns: string | null
  /** True once a turn carrying first-run rules was actually taken in this conversation. */
  firstRunRulesGiven: boolean
  /** The record's version when `memory` was set: a change since by another writer is outside. */
  memoryRecord: number
  /** MEMORY.md when the running turn started; null: unchecked, so nothing it holds is the turn's. */
  memoryAtStart: string | null
  receiptAtStart: BotTurnMemorySnapshot | null
  /** The journal read through at the last turn end; null before the first. */
  scannedThrough: number | null
  /** Monotonic counter bumped on launch, handover/plan, and turnEnded entry so stale ends never mark idle. */
  turnEpoch: number
  /** Highest completedAt observed across settled turns; null until a turn with a finite completedAt settles. */
  lastTurnCompletedAt: number | null
  /** True while a turn may be in flight (from launch/handover/plan/turnEnded entry until endBotTurnMemory settles). */
  turnActive: boolean
  /** Orca's Tools and Rules: the host's now, and what the agent holds. */
  orcaRules: BotTurnRules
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
  /** Persisted keys from the session record for resumes across host restart. */
  recordedKeys?: AgentSessionBotContextKeys
}): BotTurnGiven {
  const { files, delivered, prior, resumed, recordedKeys } = launch
  const launchedHomeKeys = { soul: fingerprint(files.soul), memory: fingerprint(files.memory) }
  // A rewind wipes the record's rules receipt; ignore in-memory `prior` from before the rewind.
  const rewound =
    prior !== undefined && prior.orcaRules.recorded !== null && launch.orcaRules.recorded === null
  const kept = resumed && !rewound ? prior : undefined
  const resumedKey = <K extends keyof AgentSessionBotContextKeys>(k: K) =>
    resumed ? (kept ? kept[k] : (recordedKeys?.[k] ?? null)) : null
  const soul = delivered ? launchedHomeKeys.soul : resumedKey('soul')
  const memory = delivered ? launchedHomeKeys.memory : resumedKey('memory')
  return {
    botId: launch.botId,
    folder: launch.folder,
    soul,
    memory,
    memoryText: delivered
      ? botMemoryKnown(null, files.memory)
      : memory !== null && kept?.memory === memory
        ? kept.memoryText
        : null,
    lastHad: {
      soul: prior?.soul ?? prior?.lastHad.soul ?? (resumed ? (recordedKeys?.soul ?? null) : null),
      memory:
        prior?.memory ?? prior?.lastHad.memory ?? (resumed ? (recordedKeys?.memory ?? null) : null)
    },
    launchedHomeKeys,
    topics: resumed ? (prior?.topics ?? null) : null,
    topicsAtStart: null,
    recentChats: resumedKey('recentChats'),
    activeWork: resumedKey('activeWork'),
    idleItems: resumedKey('idleItems'),
    needsYou: resumedKey('needsYou'),
    personTurns: resumedKey('personTurns'),
    firstRunRulesGiven: kept?.firstRunRulesGiven ?? false,
    memoryRecord: launch.memoryRecord,
    memoryAtStart: null,
    receiptAtStart: null,
    scannedThrough: null,
    turnEpoch: (prior?.turnEpoch ?? 0) + 1,
    lastTurnCompletedAt: resumed ? (prior?.lastTurnCompletedAt ?? null) : null,
    turnActive: true,
    skillsNow: null,
    skills: fingerprint(null),
    skillProjects: launch.skillProjects,
    orcaRules: botLaunchedTurnRules(launch.orcaRules)
  }
}

/** Forget what the agent holds of home files and recent chats (compaction or rewind), keeping
 *  `lastHad` so the UI row names only files that actually changed. */
export function clearedBotTurnFiles(entry: BotTurnGiven): Partial<BotTurnGiven> {
  return {
    soul: null,
    memory: null,
    memoryText: null,
    recentChats: null,
    activeWork: null,
    idleItems: null,
    needsYou: null,
    personTurns: null,
    firstRunRulesGiven: false,
    lastHad: {
      soul: entry.soul ?? entry.lastHad.soul,
      memory: entry.memory ?? entry.lastHad.memory
    }
  }
}

/** A rewind in place (Codex) drops the record's rules receipt (`held` null) without a relaunch. */
export function rewoundBotTurnFiles(entry: BotTurnGiven, held: Held): Partial<BotTurnGiven> {
  return held === null && entry.orcaRules.recorded !== null ? clearedBotTurnFiles(entry) : {}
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
  const contextKeys: AgentSessionBotContextKeys | undefined =
    soul !== entry.soul || memory !== entry.memory ? { soul, memory } : undefined
  return {
    updates: [soulNow, memoryNow, topicsNow],
    note: changed.length > 0 ? botContextNoteBody({ botId: entry.botId, changed }) : null,
    contextKeys,
    given: () => ({
      soul,
      memory,
      memoryText: botMemoryKnown(entry.memoryText, files.memory),
      memoryRecord,
      topics
    })
  }
}

const NOTHING_LIVE_FINGERPRINT = fingerprint(NOTHING_LIVE_KEY)

/** Pick only the per-turn sections whose content changed since the agent last saw them. */
export function selectBotTurnSections(
  entry: Pick<BotTurnGiven, 'recentChats' | 'activeWork'>,
  recent: BotRecentChatsSection | null
): {
  updates: string[]
  contextKeys?: Pick<AgentSessionBotContextKeys, 'recentChats' | 'activeWork'>
  given: Pick<AgentSessionBotContextKeys, 'recentChats' | 'activeWork'>
} {
  if (!recent) {
    return { updates: [], given: {} }
  }
  if (recent.sections === undefined) {
    const key = fingerprint(recent.key)
    return key === entry.recentChats
      ? { updates: [], given: {} }
      : { updates: [recent.text], contextKeys: { recentChats: key }, given: { recentChats: key } }
  }
  const updates: string[] = []
  const next: Pick<AgentSessionBotContextKeys, 'recentChats' | 'activeWork'> = {}
  const chats = recent.sections.recentChats
  if (chats) {
    const key = fingerprint(chats.key)
    if (key !== entry.recentChats) {
      updates.push(chats.text)
      next.recentChats = key
    }
  }
  const work = recent.sections.activeWork
  if (work) {
    if (work.key === NOTHING_LIVE_KEY) {
      if (entry.activeWork !== null && entry.activeWork !== NOTHING_LIVE_FINGERPRINT) {
        updates.push(work.text)
        next.activeWork = NOTHING_LIVE_FINGERPRINT
      }
    } else {
      const key = fingerprint(work.key)
      if (key !== entry.activeWork) {
        updates.push(work.text)
        next.activeWork = key
      }
    }
  }
  const hasKeys = Object.keys(next).length > 0
  return { updates, ...(hasKeys ? { contextKeys: next } : {}), given: next }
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
