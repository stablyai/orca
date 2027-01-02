// What a bot chat's agent was given, as far as Orca knows: per session, in memory.
import { join } from 'node:path'
import type { AgentJournalCursor } from '#shared/agent-session/journal/agent-session-journal-identity'
import type { AgentSessionBotContextKeys } from '#shared/agent-session/lifecycle/agent-session-record'
import { botContextNoteBody, type BotContextChange } from '#shared/bots/turns/bot-context-note'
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
import {
  type BotTurnSharedLessonsState,
  resumedSharedLessonsState,
  sharedLessonsAfterCompaction
} from '../lessons/bot-turn-shared-lessons'
import type { BotTurnCarried } from './bot-turn-carried'
import type { BotTurnMemorySnapshot } from '../soul-memory/bot-turn-memory-receipt'
import type { BotHomeFilesystem } from '../workspaces/bot-home'
import { readBotHomeFiles, type BotHomeFiles } from './bot-preamble'
import type { CompactionPrompt } from '../../native-chat/agent-session-wire/structured-agent-session-turn-context'
import type { Held } from './bot-turn-context-types'
import {
  botLaunchedTurnRules,
  botRulesKey,
  type BotLaunchedRules,
  type BotTurnRules
} from './bot-turn-rules-update'

type PromptFiles = {
  memory: string
  soul: string
  memoryText: string
  /** `botRulesKey` of the rules beside the files. */
  rules: string
  memoryUpdated?: true
  soulUpdated?: true
}

// A send can be taken before the opening commits or after compaction clears its receipts.
export function noteBotPromptUpdates(
  entry: BotTurnGiven,
  { memory, soul }: Pick<BotTurnCarried, 'memory' | 'soul'>
): void {
  for (const files of [entry.pendingPrompt, entry.prompt?.files]) {
    if (files && memory) {
      files.memoryUpdated = true
    }
    if (files && soul) {
      files.soulUpdated = true
    }
  }
}

/** Null: the agent's copy is unknown, so the next turn sends the file. */
export type BotTurnGiven = BotTurnSkills &
  BotTurnSharedLessonsState & {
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
    /** Rendered at launch, confirmed on open, and used only after a matching live compaction. */
    pendingPrompt: PromptFiles | null
    prompt: { context: string; files: PromptFiles } | null
    recovery: PromptFiles | null
    /** memory/ as the agent has seen it; null: unknown, so the next turn takes it as seen. */
    topics: BotMemoryTopics | null
    /** memory/ when the running turn started (its key); null: unchecked. */
    topicsAtStart: string | null
    lists: BotListReceipt
    /** What recent sends gave, until one is known to have never run. */
    carried: readonly BotTurnCarried[]
    /** Persisted memo of the stops said (`botIdleItemsNote`); null: none yet. */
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

// Resumed prompts normally stay with the agent, except for a new agy session, or once Claude or Codex
// compacts.
function launchMemory(memory: string | null, agent: BotLaunchedRules['agent'], delivered: boolean) {
  return delivered || agent === 'antigravity' || agent === 'claude' || agent === 'codex'
    ? botMemoryKnown(null, memory)
    : null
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
  const launchedHomeKeys = { soul: fingerprint(files.soul), memory: fingerprint(files.memory) }
  // A rewind wipes the record's rules receipt; ignore in-memory `prior` from before the rewind.
  const rewound =
    prior !== undefined && prior.orcaRules.recorded !== null && launch.orcaRules.recorded === null
  const kept = resumed && !rewound ? prior : undefined
  const resumedKey = <K extends keyof AgentSessionBotContextKeys & keyof BotTurnGiven>(k: K) =>
    resumed ? (kept ? kept[k] : (recordedKeys?.[k] ?? null)) : null
  const soul = delivered ? launchedHomeKeys.soul : resumedKey('soul')
  const memory = delivered ? launchedHomeKeys.memory : resumedKey('memory')
  const rendered = launchMemory(files.memory, launch.orcaRules.agent, delivered)
  return {
    botId: launch.botId,
    folder: launch.folder,
    soul,
    memory,
    pendingPrompt:
      rendered === null
        ? null
        : { ...launchedHomeKeys, memoryText: rendered, rules: botRulesKey(launch.orcaRules) },
    prompt: kept?.prompt ?? null,
    recovery: kept?.recovery ?? null,
    memoryText: delivered
      ? rendered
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
    ...resumedSharedLessonsState(
      resumed,
      kept,
      recordedKeys?.sharedLessons,
      launch.heldKeys?.sharedLessons
    ),
    skillProjects: launch.skillProjects,
    orcaRules: botLaunchedTurnRules(launch.orcaRules)
  }
}

export function openedBotPrompt(
  entry: BotTurnGiven | undefined,
  opened: CompactionPrompt | null
): Partial<BotTurnGiven> {
  if (!entry || !opened || entry.pendingPrompt === null) {
    return { pendingPrompt: null, prompt: null, recovery: null }
  }
  const { context } = opened
  const files = entry.pendingPrompt
  if (opened.created) {
    return {
      ...entry.launchedHomeKeys,
      memoryText: files.memoryText,
      pendingPrompt: null,
      prompt: { context, files },
      recovery: null
    }
  }
  const prior = entry.prompt
  const matches =
    prior?.context === context &&
    (opened.source === 'opening' ||
      (prior.files.soul === files.soul &&
        prior.files.memory === files.memory &&
        (entry.orcaRules.agent !== 'codex' || prior.files.rules === files.rules)))
  // Claude and Codex bring back this launch's files; what turns told the chat before them is unknown.
  const returned =
    opened.source === 'opening-or-launch'
      ? { context, files: { ...files, memoryUpdated: true as const, soulUpdated: true as const } }
      : null
  return {
    pendingPrompt: null,
    prompt: matches ? prior : returned,
    recovery: matches ? entry.recovery : null
  }
}

/** Forget what the agent holds of home files, recent chats and skill updates (compaction or
 *  rewind), keeping `lastHad` so the UI row names only files that actually changed. */
export function clearedBotTurnFiles(
  entry: BotTurnGiven,
  liveContext?: string
): Partial<BotTurnGiven> {
  return {
    soul: null,
    memory: null,
    memoryText: null,
    recovery:
      liveContext !== undefined &&
      entry.pendingPrompt === null &&
      entry.prompt?.context === liveContext
        ? entry.prompt.files
        : null,
    // An in-flight send can populate even a previously empty list after compaction.
    lists: unknownBotLists(),
    // Orca's rules are held apart from the files.
    carried: entry.carried.flatMap(({ id, orcaRules }) => (orcaRules ? [{ id, orcaRules }] : [])),
    idleItems: null,
    personTurns: null,
    firstRunRulesGiven: false,
    skills: skillsAfterCompaction(entry),
    sharedLessons: sharedLessonsAfterCompaction(entry),
    lastHad: {
      soul: entry.soul ?? entry.lastHad.soul,
      memory: entry.memory ?? entry.lastHad.memory
    }
  }
}

/** A rewind in place (Codex) drops the record's rules receipt (`held` null) without a relaunch. So can
 *  a compaction, which leaves the chat in the `context` its prompt was confirmed for. */
export function rewoundBotTurnFiles(
  entry: BotTurnGiven,
  held: Held,
  context?: string
): Partial<BotTurnGiven> {
  const sameContext = context !== undefined && entry.prompt?.context === context
  // `recorded` alone misses a rewind after a turn that broke off: planning that turn already nulled it.
  const relied = entry.orcaRules.recorded !== null || entry.prompt !== null
  return held === null && relied && !sameContext
    ? { ...clearedBotTurnFiles(entry), prompt: null, pendingPrompt: null }
    : {}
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
 *  agent is known to hold (an unknown copy goes whole), the row naming only a file that differs from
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
  const recovery = entry.memory === null ? entry.recovery : null
  const known = recovery ? recovery.memoryText : entry.memoryText
  const previousUpdate = recovery?.memoryUpdated
  // A summary may keep an update and lose its retraction, even if the chat heard both.
  const memoryNow =
    memory !== entry.memory && (memory !== recovery?.memory || previousUpdate)
      ? botMemoryUpdateText(
          known,
          files.memory ?? null,
          entry.memory === null ? { previousUpdate } : undefined
        )
      : null
  const topicsNow = entry.topics && topics ? botMemoryTopicsUpdateText(entry.topics, topics) : null
  const soulNow =
    soul !== entry.soul && (soul !== entry.recovery?.soul || entry.recovery?.soulUpdated)
      ? botSoulUpdateText(files.soul, personTurn)
      : null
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
      recovery: memory === null || soul === null ? entry.recovery : null,
      ...(files.soul === undefined ? {} : { soul }),
      ...(files.memory === undefined
        ? {}
        : {
            memory,
            memoryText: memory === recovery?.memory ? known : botMemoryKnown(known, files.memory),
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
