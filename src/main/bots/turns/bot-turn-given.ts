// What a bot chat's agent was given, as far as Orca knows: per session, in memory.
import { join } from 'node:path'
import type { AgentJournalCursor } from '#shared/agent-session/journal/agent-session-journal-identity'
import type { AgentSessionBotContextKeys } from '#shared/agent-session/lifecycle/agent-session-record'
import { BOT_HOME_PRESET_RECEIPT_FILE, BOT_HOME_SYSTEM_FILE } from '#shared/bots/bot-trusted-app'
import { botContextNoteBody, type BotContextChange } from '#shared/bots/turns/bot-context-note'
import { botSystemUpdateText, botWorkerTemplatesUpdateText } from '../bot-preset-receipt'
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
  system: string | null
  workerTemplates: string | null
  /** What the agent knows of MEMORY.md (`botMemoryKnown`), so a change sends only its lines; null:
   *  unknown. */
  memoryText: string | null
  /** The files as the chat last had them, so a post-compaction or post-rewind resend names only a
   *  file that actually changed. */
  lastHad: { soul: string | null; memory: string | null }
  /** Home file keys rendered into this launch's prompt, persisted when a fresh or rebuilt open confirms. */
  launchedHomeKeys: {
    soul: string
    memory: string
    system?: string
    workerTemplates?: string
  }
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

function buildLaunchedHomeKeys(files: BotHomeFiles): BotTurnGiven['launchedHomeKeys'] {
  return {
    soul: fingerprint(files.soul),
    memory: fingerprint(files.memory),
    ...(files.system ? { system: fingerprint(files.system) } : {}),
    ...(files.workerTemplates ? { workerTemplates: fingerprint(files.workerTemplates) } : {})
  }
}

function launchedOptionalFileKey(
  delivered: boolean,
  text: string | null | undefined,
  resumed: string | null
): string | null {
  return delivered ? fingerprint(text ?? null) : resumed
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
}): BotTurnGiven {
  const { files, delivered, prior, resumed, recordedKeys } = launch
  const lastKeys = resumed ? (recordedKeys ?? launch.heldKeys) : undefined
  const launchedHomeKeys = buildLaunchedHomeKeys(files)
  // A rewind wipes the record's rules receipt; ignore in-memory `prior` from before the rewind.
  const rewound =
    prior !== undefined && prior.orcaRules.recorded !== null && launch.orcaRules.recorded === null
  const kept = resumed && !rewound ? prior : undefined
  const resumedKey = <K extends keyof AgentSessionBotContextKeys & keyof BotTurnGiven>(k: K) =>
    resumed ? (kept ? kept[k] : (recordedKeys?.[k] ?? null)) : null
  const soul = delivered ? launchedHomeKeys.soul : resumedKey('soul')
  const memory = delivered ? launchedHomeKeys.memory : resumedKey('memory')
  const system = launchedOptionalFileKey(delivered, files.system, resumedKey('system'))
  const workerTemplates = launchedOptionalFileKey(
    delivered,
    files.workerTemplates,
    resumedKey('workerTemplates')
  )
  return {
    botId: launch.botId,
    folder: launch.folder,
    soul,
    memory,
    system,
    workerTemplates,
    memoryText: delivered
      ? botMemoryKnown(null, files.memory)
      : memory !== null && kept?.memory === memory
        ? kept.memoryText
        : null,
    lastHad: {
      soul: prior?.soul ?? prior?.lastHad.soul ?? lastKeys?.soul ?? null,
      memory: prior?.memory ?? prior?.lastHad.memory ?? lastKeys?.memory ?? null
    },
    launchedHomeKeys,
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

/** Forget what the agent holds of home files, recent chats and skill updates (compaction or
 *  rewind), keeping `lastHad` so the UI row names only files that actually changed. */
export function clearedBotTurnFiles(entry: BotTurnGiven): Partial<BotTurnGiven> {
  return {
    soul: null,
    memory: null,
    system: null,
    workerTemplates: null,
    memoryText: null,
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
      memory: entry.memory ?? entry.lastHad.memory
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
  const { soul, memory, system, workerTemplates } = await readBotHomeFiles(fs, folder)
  const known = async (text: string | null, name: string) =>
    text !== null ||
    !fs.fileMissing ||
    ((await fs.fileMissing(join(folder, name))) && !(await fs.fileMissing(folder)))
      ? text
      : undefined
  return {
    soul: await known(soul, 'SOUL.md'),
    memory: await known(memory, 'MEMORY.md'),
    system: await known(system ?? null, BOT_HOME_SYSTEM_FILE),
    workerTemplates: await known(workerTemplates ?? null, BOT_HOME_PRESET_RECEIPT_FILE)
  }
}

/** SOUL.md, MEMORY.md and memory/ as a turn of any kind sends them: each that differs from what the
 *  agent is known to hold (an unknown copy goes whole), the row naming only a file that differs from
 *  what the chat last had, and what the agent holds once the turn is taken. `memoryRecord` is the
 *  record's version from before the files were read, so a write landing during the read stays
 *  another writer's. A file whose text is unknown sends nothing and stays as last given; memory/
 *  goes by MEMORY.md. */
function computeOptionalHomeUpdates(
  entry: Pick<BotTurnGiven, 'system' | 'workerTemplates'>,
  files: Pick<BotTurnHomeFiles, 'system' | 'workerTemplates'>,
  personTurn: boolean
) {
  const emptyKey = fingerprint(null)
  const system = files.system === undefined ? entry.system : fingerprint(files.system)
  const workerTemplates =
    files.workerTemplates === undefined ? entry.workerTemplates : fingerprint(files.workerTemplates)
  const systemNow =
    system !== entry.system && (entry.system !== null || system !== emptyKey)
      ? botSystemUpdateText(files.system, personTurn)
      : null
  const workerTemplatesNow =
    workerTemplates !== entry.workerTemplates &&
    (entry.workerTemplates !== null || workerTemplates !== emptyKey)
      ? botWorkerTemplatesUpdateText(files.workerTemplates)
      : null
  const contextKeys: AgentSessionBotContextKeys = {
    ...(systemNow !== null && system ? { system } : {}),
    ...(workerTemplatesNow !== null && workerTemplates ? { workerTemplates } : {})
  }
  const given: Partial<Pick<BotTurnGiven, 'system' | 'workerTemplates'>> = {
    ...(files.system === undefined ? {} : { system }),
    ...(files.workerTemplates === undefined ? {} : { workerTemplates })
  }
  return {
    updates: [systemNow, workerTemplatesNow],
    carried: { system: systemNow !== null, workerTemplates: workerTemplatesNow !== null },
    contextKeys,
    hasContextKeys: systemNow !== null || workerTemplatesNow !== null,
    given
  }
}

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
    memory !== entry.memory ? botMemoryUpdateText(entry.memoryText, files.memory ?? null) : null
  const topicsNow = entry.topics && topics ? botMemoryTopicsUpdateText(entry.topics, topics) : null
  const soulNow = soul !== entry.soul ? botSoulUpdateText(files.soul, personTurn) : null
  const optional = computeOptionalHomeUpdates(entry, files, personTurn)
  // The row names only a file that differs from what the chat last had, not a resume's resend.
  const hadSoul = entry.soul ?? entry.lastHad.soul
  const hadMemory = entry.memory ?? entry.lastHad.memory
  const changed: BotContextChange[] = [
    ...(soulNow && soul !== hadSoul ? ['soul' as const] : []),
    ...((memoryNow && memory !== hadMemory) || topicsNow ? ['memory' as const] : [])
  ]
  const contextKeys: AgentSessionBotContextKeys | undefined =
    soul !== entry.soul || memory !== entry.memory || optional.hasContextKeys
      ? {
          ...(files.soul !== undefined && soul ? { soul } : {}),
          ...(files.memory !== undefined && memory ? { memory } : {}),
          ...optional.contextKeys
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
    updates: [soulNow, ...optional.updates, memoryNow, topicsNow],
    note: changed.length > 0 ? botContextNoteBody({ botId: entry.botId, changed }) : null,
    contextKeys,
    carried: {
      soul: soulNow !== null,
      ...optional.carried,
      memory: memoryNow !== null,
      ...(topicsNow && entry.topics
        ? { topics: changedBotMemoryTopics(entry.topics, topicsRead) }
        : {})
    },
    given: () => ({
      ...(files.soul === undefined ? {} : { soul }),
      ...optional.given,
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
