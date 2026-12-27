// What a bot chat's agent was given, as far as Orca knows: per session, in memory.
import { join } from 'node:path'
import type { AgentJournalCursor } from '../../../shared/agent-session/journal/agent-session-journal-identity'
import type {
  AgentSessionBotContextKeys,
  AgentSessionHomeKeys
} from '../../../shared/agent-session/lifecycle/agent-session-record'
import {
  botContextNoteBody,
  type BotContextChange
} from '../../../shared/bots/turns/bot-context-note'
import { type BotListReceipt, freshBotLists, unknownBotLists } from './bot-turn-lists'
import type { BotMemoryTopics } from '../soul-memory/bot-turn-memory-update'
import {
  botMemoryKnown,
  botMemoryTopicsKey,
  botMemoryTopicsUpdateText,
  botMemoryUpdateText,
  botSoulUpdateText,
  changedBotMemoryTopics,
  botTurnFingerprint as fingerprint
} from '../soul-memory/bot-turn-memory-update'
import { type BotTurnSkills, skillsAfterCompaction } from '../skills/bot-turn-linked-skills'
import type { BotTurnCarried } from './bot-turn-carried'
import type { BotTurnMemorySnapshot } from '../soul-memory/bot-turn-memory-receipt'
import type { BotHomeFilesystem } from '../workspaces/bot-home'
import { readBotHomeFiles, type BotHomeFiles } from './bot-preamble'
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
  lastHad: { soul: string | null; memory: string | null; memoryText: string | null }
  /** Home file keys rendered into this launch's prompt, persisted when a fresh or rebuilt open confirms. */
  launchedHomeKeys: { soul: string; memory: string }
  /** MEMORY.md as this launch's prompt states it. */
  launchedMemory: string
  /** memory/ as the agent has seen it; null: unknown, so the next turn takes it as seen. */
  topics: BotMemoryTopics | null
  /** memory/ when the running turn started (its key); null: unchecked. */
  topicsAtStart: string | null
  lists: BotListReceipt
  /** What recent sends gave, until one is known to have never run. */
  carried: readonly BotTurnCarried[]
  /** Persisted idle-item memo (`JSON.stringify([[number, lastEventId], ...])`); null: none yet. */
  idleItems: string | null
  /** Persisted person-turn count for the unanswered-question reminder; null: none yet. */
  personTurns: string | null
  /** True once a turn carrying first-run rules was actually taken in this conversation. */
  firstRunRulesGiven: boolean
  /** The record's version when `memory` was set, or when a turn started that could not read the file: a
   *  change since by another writer is outside. */
  memoryRecord: number
  /** MEMORY.md when the running turn started; null: unchecked, so nothing it holds is the turn's. */
  memoryAtStart: string | null
  receiptAtStart: BotTurnMemorySnapshot | null
  /** The chat's compactions when the running turn started: one since may have dropped its edits. */
  compactionsAtStart: number
  /** The journal read through at the last turn end; null before the first. */
  scannedThrough: number | null
  /** Where the chat's last turn end before Orca started read through; null: not saved. */
  resumedAfter: AgentJournalCursor | null
  /** Monotonic counter bumped on launch, handover/plan, and turnEnded entry so stale ends never mark idle. */
  turnEpoch: number
  /** Highest completedAt observed across settled turns; null until a turn with a finite completedAt settles. */
  lastTurnCompletedAt: number | null
  /** True while a turn may be in flight (from launch/handover/plan/turnEnded entry until endBotTurnMemory settles). */
  turnActive: boolean
  /** The latest turn whose facts no turn end has marked yet; null: none. */
  untaggedEpoch: number | null
  /** Orca's Tools and Rules: the host's now, and what the agent holds. */
  orcaRules: BotTurnRules
}

export function runningBotTurn(turnEpoch: number) {
  return { turnEpoch, turnActive: true, untaggedEpoch: turnEpoch }
}

export const readThroughKey = ({ epoch, sequence }: AgentJournalCursor): string =>
  `${epoch}:${sequence}`

function parsedReadThrough(key: string | undefined): AgentJournalCursor | null {
  const [, epoch, digits] = /^(.+):(\d+)$/.exec(key ?? '') ?? []
  const sequence = Number(digits)
  return epoch && Number.isSafeInteger(sequence) ? { epoch, sequence } : null
}

/** What a launch gave its agent: the files when `delivered`, memory/ as the session's agent last saw
 *  it when `resumed` (so a topic edited while it was stopped is told). */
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
  /** What it held before a compaction cleared them. */
  heldKeys?: AgentSessionBotContextKeys
  compactions: number
}): BotTurnGiven {
  const { files, delivered, prior, resumed, recordedKeys } = launch
  const lastKeys = resumed ? (recordedKeys ?? launch.heldKeys) : undefined
  const launchedHomeKeys = { soul: fingerprint(files.soul), memory: fingerprint(files.memory) }
  // A rewind wipes the record's rules receipt; ignore in-memory `prior` from before the rewind.
  const rewound =
    prior !== undefined && prior.orcaRules.recorded !== null && launch.orcaRules.recorded === null
  const kept = resumed && !rewound ? prior : undefined
  const resumedKey = <K extends keyof AgentSessionBotContextKeys & keyof BotTurnGiven>(k: K) =>
    resumed ? (kept ? kept[k] : (recordedKeys?.[k] ?? null)) : null
  const soul = delivered ? launchedHomeKeys.soul : resumedKey('soul')
  const memory = delivered ? launchedHomeKeys.memory : resumedKey('memory')
  const launchedMemory = botMemoryKnown(null, files.memory)
  return {
    botId: launch.botId,
    folder: launch.folder,
    soul,
    memory,
    memoryText: delivered
      ? launchedMemory
      : memory !== null && kept?.memory === memory
        ? kept.memoryText
        : null,
    lastHad: {
      soul: prior?.soul ?? prior?.lastHad.soul ?? lastKeys?.soul ?? null,
      memory: prior?.memory ?? prior?.lastHad.memory ?? lastKeys?.memory ?? null,
      memoryText: prior ? lastBotMemoryText(prior) : null
    },
    launchedHomeKeys,
    launchedMemory,
    topics: resumed ? (prior?.topics ?? null) : null,
    topicsAtStart: null,
    // A failed receipt write can leave a stale digest on disk. Trust only this host's live copy.
    lists: resumed ? (kept?.lists ?? unknownBotLists()) : freshBotLists(),
    carried: kept?.carried ?? [],
    idleItems: resumedKey('idleItems'),
    personTurns: resumedKey('personTurns'),
    firstRunRulesGiven: kept?.firstRunRulesGiven ?? false,
    memoryRecord: launch.memoryRecord,
    memoryAtStart: null,
    receiptAtStart: null,
    compactionsAtStart: launch.compactions,
    scannedThrough: kept?.scannedThrough ?? null,
    resumedAfter: kept
      ? kept.resumedAfter
      : parsedReadThrough(resumed ? recordedKeys?.readThrough : undefined),
    turnEpoch: (prior?.turnEpoch ?? 0) + 1,
    lastTurnCompletedAt: resumed ? (prior?.lastTurnCompletedAt ?? null) : null,
    turnActive: true,
    untaggedEpoch: prior?.untaggedEpoch ?? null,
    skillsNow: null,
    skills: fingerprint(null),
    launchedSkills: fingerprint(null),
    skillProjects: launch.skillProjects,
    orcaRules: botLaunchedTurnRules(launch.orcaRules)
  }
}

/** What the chat last knew of MEMORY.md, a compaction or rewind since aside. */
export const lastBotMemoryText = (entry: BotTurnGiven): string | null =>
  entry.memory === null ? entry.lastHad.memoryText : entry.memoryText

/** Forget what the agent holds of home files, recent chats and skill updates (compaction or
 *  rewind), keeping `lastHad` so the UI row names only files that actually changed. A file whose
 *  copy the compaction `restored` is the one the chat last had stays held. */
export function clearedBotTurnFiles(
  entry: BotTurnGiven,
  restored?: AgentSessionHomeKeys
): Partial<BotTurnGiven> {
  const memory = entry.memory !== null && entry.memory === restored?.memory ? entry.memory : null
  const hadText = lastBotMemoryText(entry)
  return {
    soul: entry.soul !== null && entry.soul === restored?.soul ? entry.soul : null,
    memory,
    // Changed since, MEMORY.md is told as its change from the restored copy, when both are known.
    memoryText:
      restored?.memory === entry.launchedHomeKeys.memory && (memory !== null || hadText !== null)
        ? entry.launchedMemory
        : null,
    // An in-flight send can populate even a previously empty list after compaction.
    lists: unknownBotLists(),
    // Orca's rules are held apart from the files.
    carried: entry.carried.flatMap(({ id, orcaRules }) => (orcaRules ? [{ id, orcaRules }] : [])),
    idleItems: null,
    personTurns: null,
    firstRunRulesGiven: false,
    skills: skillsAfterCompaction(entry),
    lastHad: {
      soul: entry.soul ?? entry.lastHad.soul,
      memory: entry.memory ?? entry.lastHad.memory,
      memoryText: hadText
    }
  }
}

/** A rewind in place (Codex) drops the record's rules receipt (`held` null) without a relaunch. */
export function rewoundBotTurnFiles(entry: BotTurnGiven, held: Held): Partial<BotTurnGiven> {
  return held === null && entry.orcaRules.recorded !== null ? clearedBotTurnFiles(entry) : {}
}

/** What a turn reads of the home: null for a file deleted from it, undefined when nothing says what the
 *  file holds now (the whole home is gone, or the file can't be read). */
type BotTurnHomeFiles = { [K in keyof BotHomeFiles]: BotHomeFiles[K] | undefined }

export async function readBotTurnHomeFiles(
  fs: Pick<BotHomeFilesystem, 'readText'> & Partial<Pick<BotHomeFilesystem, 'fileMissing'>>,
  folder: string
): Promise<BotTurnHomeFiles> {
  const { soul, memory } = await readBotHomeFiles(fs, folder)
  const known = async (text: string | null, name: string) =>
    text !== null ||
    !fs.fileMissing ||
    ((await fs.fileMissing(join(folder, name))) && !(await fs.fileMissing(folder)))
      ? text
      : undefined
  return { soul: await known(soul, 'SOUL.md'), memory: await known(memory, 'MEMORY.md') }
}

/** SOUL.md, MEMORY.md and memory/ as a turn of any kind sends them: each that differs from what the
 *  agent is known to hold (an unknown copy goes whole, or as its change from the one a compaction
 *  restored), the row naming only a file that differs from
 *  what the chat last had, and what the agent holds once the turn is taken. `memoryRecord` is the
 *  record's version from before the files were read, so a write landing during the read stays
 *  another writer's. A file whose text is unknown sends nothing and stays as last given; memory/
 *  goes by MEMORY.md. */
export function botTurnHomeUpdate(
  entry: BotTurnGiven,
  files: BotTurnHomeFiles,
  topicsRead: BotMemoryTopics,
  memoryRecord: number,
  personTurn: boolean
) {
  const topics = files.memory === undefined ? entry.topics : topicsRead
  const soul = files.soul === undefined ? entry.soul : fingerprint(files.soul)
  const memory = files.memory === undefined ? entry.memory : fingerprint(files.memory)
  const memoryNow =
    memory !== entry.memory
      ? botMemoryUpdateText(
          entry.memoryText,
          files.memory ?? null,
          entry.memory === null ? entry.lastHad.memoryText : null
        )
      : null
  const topicsNow = entry.topics && topics ? botMemoryTopicsUpdateText(entry.topics, topics) : null
  const soulNow = soul !== entry.soul ? botSoulUpdateText(files.soul, personTurn) : null
  // The row names only a file that differs from what the chat last had, not a resume's resend.
  const hadSoul = entry.soul ?? entry.lastHad.soul
  const hadMemory = entry.memory ?? entry.lastHad.memory
  const changed: BotContextChange[] = [
    ...(soulNow && soul !== hadSoul ? ['soul' as const] : []),
    ...((memoryNow && memory !== hadMemory) || topicsNow ? ['memory' as const] : [])
  ]
  const contextKeys: AgentSessionBotContextKeys | undefined =
    soul !== entry.soul || memory !== entry.memory
      ? {
          ...(files.soul !== undefined && soul ? { soul } : {}),
          ...(files.memory !== undefined && memory ? { memory } : {})
        }
      : undefined
  return {
    atStart: {
      memoryAtStart: files.memory === undefined ? null : memory,
      receiptAtStart:
        files.memory === undefined
          ? null
          : { memory: files.memory, topics: topicsRead, version: memoryRecord },
      topicsAtStart: files.memory === undefined ? null : botMemoryTopicsKey(topicsRead),
      ...(entry.topics ? {} : { topics }),
      ...(files.memory === undefined ? { memoryRecord } : {})
    },
    updates: [soulNow, memoryNow, topicsNow],
    note: changed.length > 0 ? botContextNoteBody({ botId: entry.botId, changed }) : null,
    contextKeys,
    carried: {
      soul: soulNow !== null,
      memory: memoryNow !== null,
      ...(topicsNow && entry.topics
        ? { topics: changedBotMemoryTopics(entry.topics, topicsRead) }
        : {})
    },
    given: () => ({
      ...(files.soul === undefined ? {} : { soul }),
      ...(files.memory === undefined
        ? {}
        : {
            memory,
            memoryText: botMemoryKnown(entry.memoryText, files.memory),
            memoryRecord,
            topics: topicsRead
          })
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

export function mergeBotTurnContextKeys(
  homeKeys: AgentSessionBotContextKeys | undefined,
  note: { idleKey?: string; turns?: string } | null,
  listKeys?: AgentSessionBotContextKeys
): {
  noteKeys: Pick<AgentSessionBotContextKeys, 'idleItems' | 'personTurns'>
  botContextKeys: AgentSessionBotContextKeys | undefined
} {
  const noteKeys = {
    ...(note?.idleKey ? { idleItems: note.idleKey } : {}),
    ...(note?.turns ? { personTurns: note.turns } : {})
  }
  const botContextKeys =
    homeKeys || listKeys || Object.keys(noteKeys).length > 0
      ? { ...homeKeys, ...listKeys, ...noteKeys }
      : undefined
  return { noteKeys, botContextKeys }
}
