// One owner for per-chat files in Orca's own data: strip secrets/rebuildables at rest, remove on forget, sweep orphans.

import { lstat, rm } from 'node:fs/promises'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { agentSessionLeaseIsReleased } from '../../../shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'
import { yieldToEventLoop } from '../../../shared/concurrency/event-loop-yield'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import type { StructuredAgentSessionLogger } from '../agent-session-wire/host/structured-agent-session-logger'
import { nativeChatScratchFolderName } from '../conversation-files/native-chat-scratch-folder'
import * as temporaryFiles from '../conversation-files/native-chat-temporary-sweep'
import type { ChatTemporaryBudgetCursor } from '../conversation-files/native-chat-temporary-budget'
import { scheduleChatFileCleanupSweep } from './chat-file-cleanup-schedule'
import { createOrcaDataChatFileEntries } from './chat-file-cleanup-entries'

export type ChatFileCleanupRecord = Pick<AgentSessionRecord, 'sessionId' | 'provider' | 'lease'> &
  Partial<Pick<AgentSessionRecord, 'accountHome' | 'launchedAccount' | 'location'>>

export type ChatFileCleanupCandidate = {
  path: string
  folderName?: string
  minAgeMs?: number
  remove?: () => Promise<boolean | void>
}

export type ChatFileCleanupEntry = {
  name: string
  appliesToStrip?: (record: ChatFileCleanupRecord) => boolean
  stripAtRest?: (record: ChatFileCleanupRecord) => Promise<boolean | void>
  removeForChat: (record: ChatFileCleanupRecord) => Promise<void>
  listCandidates?: (isStopped?: () => boolean) => Promise<readonly ChatFileCleanupCandidate[]>
}

export type ChatFileCleanupDeps = {
  stateDirectory: string
  temporaryStorage?: temporaryFiles.ChatTemporarySweepHooks
  /** Include unreadable chats; null means the roster cannot be trusted. */
  listHeldSessionIds: () => readonly string[] | null
  /** Null when the store is read-only or unavailable. */
  listRecords: () => readonly ChatFileCleanupRecord[] | null
  getRecord: (sessionId: string) => ChatFileCleanupRecord | null | undefined
  hasLiveChild: (sessionId: string) => boolean
  serialize: <T>(sessionId: string, task: () => Promise<T>) => Promise<T>
  reconcileRestartLeases?: () => Promise<void>
  deleteSessionCheckpoints: (sessionId: string) => Promise<unknown>
  logger: StructuredAgentSessionLogger
  now?: () => number
  remove?: (path: string) => Promise<void>
  extraEntries?: readonly ChatFileCleanupEntry[]
  entries?: readonly ChatFileCleanupEntry[]
}

export type ChatFileCleanupSweepResult = { removed: number; stripped: number; failed: number }

export type ChatFileCleanup = {
  chatAgentEnded: (record: ChatFileCleanupRecord) => Promise<void>
  chatForgotten: (record: ChatFileCleanupRecord) => Promise<void>
  sweep: (isStopped?: () => boolean) => Promise<ChatFileCleanupSweepResult>
  start: () => () => void
}

export type ChatFileCleanupHost = { deleteSessionCheckpoints?: (id: string) => Promise<unknown> }

const hostCleanups = new WeakMap<ChatFileCleanupHost, ChatFileCleanup>()

export function bindHostChatFileCleanup(host: ChatFileCleanupHost, cleanup: ChatFileCleanup): void {
  hostCleanups.set(host, cleanup)
}

export async function forgetHostChatFiles(
  host: ChatFileCleanupHost,
  record: ChatFileCleanupRecord
): Promise<void> {
  const cleanup = hostCleanups.get(host)
  await (cleanup
    ? cleanup.chatForgotten(record)
    : host.deleteSessionCheckpoints?.(record.sessionId))
}

const MAX_OPERATIONS_PER_RUN = 200
const MAX_FAILURES_PER_ENTRY = 32
const YIELD_EVERY = 32

const defaultRemove = (path: string): Promise<void> =>
  rm(path, { recursive: true, force: true, maxRetries: 3 })

async function buildHeldFolderSet(
  held: readonly string[],
  isStopped: () => boolean
): Promise<Set<string>> {
  const set = new Set<string>()
  for (let i = 0; i < held.length && !isStopped(); i += 1) {
    if (i > 0 && i % YIELD_EVERY === 0) {
      await yieldToEventLoop()
    }
    set.add(nativeChatScratchFolderName(held[i]))
  }
  return set
}

export function createChatFileCleanup(deps: ChatFileCleanupDeps): ChatFileCleanup {
  const entries = deps.entries ?? [
    ...createOrcaDataChatFileEntries(deps),
    ...(deps.extraEntries ?? [])
  ]
  const remove = deps.remove ?? defaultRemove
  const now = deps.now ?? Date.now
  // Rotate starting offset per strip entry and starting stripper across sweeps for fairness.
  const stripCursors = new Map<string, number>()
  let stripperOffset = 0
  const recentUntil = new Map<string, number>()
  const budgetCursor: ChatTemporaryBudgetCursor = { checkouts: new Map() }

  const isAtRest = (
    record: ChatFileCleanupRecord | null | undefined
  ): record is ChatFileCleanupRecord =>
    Boolean(
      record && agentSessionLeaseIsReleased(record.lease) && !deps.hasLiveChild(record.sessionId)
    )

  const chatAgentEnded = async (record: ChatFileCleanupRecord): Promise<void> => {
    if (!isAtRest(record)) {
      return
    }
    for (const entry of entries) {
      if (!entry.stripAtRest || (entry.appliesToStrip && !entry.appliesToStrip(record))) {
        continue
      }
      try {
        await entry.stripAtRest(record)
      } catch (error) {
        deps.logger.warn('chat file strip at rest failed', {
          scope: 'chatFiles.strip',
          entry: entry.name,
          sessionId: record.sessionId,
          error
        })
      }
    }
  }

  const chatForgotten = async (record: ChatFileCleanupRecord): Promise<void> => {
    for (const entry of entries) {
      try {
        await entry.removeForChat(record)
      } catch (error) {
        deps.logger.warn('chat file removal failed', {
          scope: 'chatFiles.forget',
          entry: entry.name,
          sessionId: record.sessionId,
          error
        })
      }
    }
  }

  const sweep = async (
    isStopped: () => boolean = () => false,
    signal?: AbortSignal
  ): Promise<ChatFileCleanupSweepResult> => {
    const result: ChatFileCleanupSweepResult = { removed: 0, stripped: 0, failed: 0 }
    let ops = 0
    let visited = 0

    // List all candidate roots first so the subsequent roster read includes any chat created meanwhile.
    const listed: {
      entry: ChatFileCleanupEntry
      candidates: readonly ChatFileCleanupCandidate[]
    }[] = []
    for (const entry of entries) {
      if (isStopped()) {
        return result
      }
      if (!entry.listCandidates) {
        continue
      }
      try {
        const candidates = await entry.listCandidates(isStopped)
        if (candidates.length > 0) {
          listed.push({ entry, candidates })
        }
      } catch (error) {
        result.failed += 1
        deps.logger.warn('chat file sweep listing failed', {
          scope: 'chatFiles.sweep',
          entry: entry.name,
          error
        })
      }
    }

    const held = deps.listHeldSessionIds()
    if (!held) {
      return result
    }
    if (deps.temporaryStorage && !isStopped()) {
      const temporary = await temporaryFiles.sweepChatTemporaryFolders(
        {
          ...deps.temporaryStorage,
          stateDirectory: deps.stateDirectory,
          listHeldSessionIds: deps.listHeldSessionIds,
          canRemoveSession: deps.temporaryStorage.canRemoveTemporarySession,
          logger: deps.logger
        },
        recentUntil,
        isStopped,
        budgetCursor,
        signal
      )
      result.removed += temporary.removed
      result.failed += temporary.failed
    }
    if (listed.length > 0) {
      const heldFolders = await buildHeldFolderSet(held, isStopped)
      const runNow = now()
      for (const { entry, candidates } of listed) {
        let entryFailures = 0
        for (const candidate of candidates) {
          if (isStopped() || ops >= MAX_OPERATIONS_PER_RUN) {
            return result
          }
          if (entryFailures >= MAX_FAILURES_PER_ENTRY) {
            break
          }
          if (++visited % YIELD_EVERY === 0) {
            await yieldToEventLoop()
          }
          if (candidate.folderName !== undefined && heldFolders.has(candidate.folderName)) {
            continue
          }
          try {
            if (candidate.minAgeMs !== undefined) {
              const st = await lstat(candidate.path).catch((e: unknown) =>
                isDefinitiveAbsence(e) ? null : Promise.reject(e)
              )
              if (!st || runNow - st.mtimeMs < candidate.minAgeMs) {
                continue
              }
            }
            const removed = await (candidate.remove ? candidate.remove() : remove(candidate.path))
            if (removed !== false) {
              result.removed += 1
              ops += 1
            }
          } catch (error) {
            result.failed += 1
            entryFailures += 1
            ops += 1
            deps.logger.warn('unowned chat file could not be removed', {
              scope: 'chatFiles.sweep',
              entry: entry.name,
              error
            })
          }
        }
      }
    }

    const strippers = entries.filter((entry) => entry.stripAtRest)
    if (strippers.length === 0 || isStopped() || ops >= MAX_OPERATIONS_PER_RUN) {
      return result
    }
    // Reconcile unreconciled leases from an earlier crash so dead chats can be stripped at rest.
    await deps.reconcileRestartLeases?.().catch((error: unknown) => {
      deps.logger.warn('chat file sweep lease reconciliation failed', {
        scope: 'chatFiles.sweep',
        error
      })
    })
    const records = deps.listRecords()
    if (!records || records.length === 0) {
      return result
    }
    const startStripper = stripperOffset % strippers.length
    stripperOffset = (startStripper + 1) % strippers.length
    for (let s = 0; s < strippers.length; s += 1) {
      const entry = strippers[(startStripper + s) % strippers.length]
      let entryFailures = 0
      const startAt = (stripCursors.get(entry.name) ?? 0) % records.length
      for (let i = 0; i < records.length; i += 1) {
        if (
          isStopped() ||
          ops >= MAX_OPERATIONS_PER_RUN ||
          entryFailures >= MAX_FAILURES_PER_ENTRY
        ) {
          break
        }
        const index = (startAt + i) % records.length
        stripCursors.set(entry.name, (index + 1) % records.length)
        const record = records[index]
        if (++visited % YIELD_EVERY === 0) {
          await yieldToEventLoop()
        }
        if (!isAtRest(record) || (entry.appliesToStrip && !entry.appliesToStrip(record))) {
          continue
        }
        await deps.serialize(record.sessionId, async () => {
          const current = deps.getRecord(record.sessionId)
          if (!isAtRest(current)) {
            return
          }
          try {
            const changed = await entry.stripAtRest!(current)
            if (changed !== false) {
              result.stripped += 1
              ops += 1
            }
          } catch (error) {
            result.failed += 1
            entryFailures += 1
            ops += 1
            deps.logger.warn('chat file strip during sweep failed', {
              scope: 'chatFiles.sweep',
              entry: entry.name,
              sessionId: current.sessionId,
              error
            })
          }
        })
      }
    }

    return result
  }

  const start = () =>
    scheduleChatFileCleanupSweep(sweep, deps.logger, Boolean(deps.temporaryStorage))

  return { chatAgentEnded, chatForgotten, sweep, start }
}
