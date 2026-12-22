import { unlink } from 'node:fs/promises'
import { join } from 'node:path'
import {
  historyStoreIdentity,
  isHistoryIndexPendingStoreCurrent
} from './codex-history-store-state'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { healPendingCodexAccountThreads } from '../index/codex-account-session-index-heal'
import { resolveCodexStoreRolloutCandidatePaths } from '../index/codex-session-index-heal-filter'
import type { CodexSessionIndexHealOptions } from '../index/codex-session-index-heal'
import { parseCodexRolloutThreadId } from '../rollouts/codex-rollout-thread-id'
import { listCodexIndexPendingRollouts } from './codex-account-history-links'

let stopping = false
const hostHealsByPendingDir = new Map<string, Promise<void>>()
type HostHealRequest = {
  pendingDir: string
  storeHome: string
  passes: { isPaused: () => boolean; started: () => number }
}
const pendingRequests = new Map<string, HostHealRequest>()
// Stores whose last heal stopped or failed with work left; a later launch retries them.
const incompleteHeals = new Set<string>()

export class CodexHistoryPassProgress {
  private active = 0
  private generation = 0

  readonly isPaused = (): boolean => this.active > 0
  readonly started = (): number => this.generation

  async run<Result>(job: () => Promise<Result>): Promise<Result> {
    this.active += 1
    this.generation += 1
    try {
      return await job()
    } finally {
      this.active -= 1
      resumeHostCodexIndexHeals()
    }
  }
}

export function hasIncompleteHostCodexIndexHeal(pendingDir: string): boolean {
  return incompleteHeals.has(historyStoreIdentity(pendingDir))
}

/** Stops background index work at quit; settled rows and markers are kept. */
export function stopCodexAccountHistoryWork(): void {
  stopping = true
}

export function isCodexAccountHistoryWorkStopping(): boolean {
  return stopping
}

/**
 * Codex's own `thread/read` against the store indexes each moved rollout, newest first, so
 * the store's /resume list shows it; a marker dies once its read settles (a failure retries
 * on a later launch).
 */
export async function healCodexIndexPendingRollouts(args: {
  storeHome: string
  stateDbCodexHomePath?: string
  rolloutNames: readonly string[]
  clear: (rolloutNames: readonly string[]) => Promise<void>
  /** True once a history pass started after this heal did: its markers may name unmoved files. */
  passStartedSince?: () => boolean
  options?: CodexSessionIndexHealOptions
}): Promise<boolean> {
  const pending = new Map<string, string>()
  // A thread may own several rollouts (a .zst twin, a revert); one read settles them all.
  const markersByThreadId = new Map<string, string[]>()
  const rolloutPathsByThreadId = new Map<string, string[]>()
  const stateDbHome = args.stateDbCodexHomePath ?? args.storeHome
  const withoutThread: string[] = []
  for (const name of args.rolloutNames) {
    const rollout = parseCodexRolloutThreadId(name)
    if (rollout) {
      if ((pending.get(rollout.threadId) ?? '') < rollout.rolloutStamp) {
        pending.set(rollout.threadId, rollout.rolloutStamp)
      }
      const markers = markersByThreadId.get(rollout.threadId) ?? []
      markers.push(name)
      markersByThreadId.set(rollout.threadId, markers)
      const paths = rolloutPathsByThreadId.get(rollout.threadId) ?? []
      paths.push(...resolveCodexStoreRolloutCandidatePaths(stateDbHome, name, rollout.rolloutStamp))
      rolloutPathsByThreadId.set(rollout.threadId, paths)
    } else {
      withoutThread.push(name)
    }
  }
  if (withoutThread.length > 0) {
    // No thread id means no read can ever settle it.
    await args.clear(withoutThread)
  }
  if (pending.size === 0) {
    return true
  }
  if (stopping) {
    return false
  }
  const options = args.options ?? {}
  const summary = await healPendingCodexAccountThreads(args.storeHome, pending, {
    ...options,
    stateDbCodexHomePath: stateDbHome,
    rolloutPathsByThreadId,
    shouldStop: () => stopping || options.shouldStop?.() === true,
    onSkippedThreads: async (threadIds) => {
      const names = threadIds.flatMap((threadId) => markersByThreadId.get(threadId) ?? [])
      if (names.length > 0) {
        await args.clear(names)
      }
    },
    afterBatch: async (settled) => {
      await options.afterBatch?.(settled)
      // A file a newer pass has yet to move reads as missing; its marker must stay.
      const keepMissing = args.passStartedSince?.() === true
      await args.clear(
        settled
          .filter(({ outcome }) => outcome === 'healed' || (outcome === 'missing' && !keepMissing))
          .flatMap(({ threadId }) => markersByThreadId.get(threadId) ?? [])
      )
    }
  })
  return summary.outcome === 'completed' || summary.outcome === 'up-to-date'
}

/**
 * One background pass per store, and only while no history pass runs (`isPaused`): a pass may
 * have recorded markers for files not moved yet, which a read would wrongly settle as missing.
 * A request while one runs reruns it afterwards, from whatever markers are left.
 */
export function requestHostCodexIndexHeal(
  pendingDir: string,
  storeHome: string,
  passes: { isPaused: () => boolean; started: () => number }
): void {
  const key = historyStoreIdentity(pendingDir)
  if (stopping) {
    return
  }
  pendingRequests.set(key, { pendingDir, storeHome, passes })
  if (passes.isPaused()) {
    incompleteHeals.add(key)
  }
  resumeHostCodexIndexHeals()
}

export function resumeHostCodexIndexHeals(): void {
  if (stopping) {
    return
  }
  for (const [key, request] of pendingRequests) {
    if (!request.passes.isPaused() && !hostHealsByPendingDir.has(key)) {
      pendingRequests.delete(key)
      startHostCodexIndexHeal(key, request)
    }
  }
}

function startHostCodexIndexHeal(key: string, request: HostHealRequest): void {
  const { pendingDir, storeHome, passes } = request
  const { isPaused } = passes
  const startedAtRequest = passes.started()
  const task = isHistoryIndexPendingStoreCurrent(pendingDir, storeHome)
    .then(async (current) => {
      if (!current) {
        return false
      }
      const rolloutNames = await listCodexIndexPendingRollouts(pendingDir)
      return healCodexIndexPendingRollouts({
        storeHome,
        rolloutNames,
        clear: async (names) => {
          if (!(await isHistoryIndexPendingStoreCurrent(pendingDir, storeHome))) {
            throw new Error('Codex history repair no longer owns its pending directory')
          }
          for (const name of names) {
            await unlink(join(pendingDir, name)).catch((error: unknown) => {
              if (!isDefinitiveAbsence(error)) {
                throw error
              }
            })
          }
        },
        passStartedSince: () => passes.started() !== startedAtRequest,
        options: { shouldStop: isPaused }
      })
    })
    .then((finished) => {
      if (finished) {
        incompleteHeals.delete(key)
      } else {
        incompleteHeals.add(key)
        if (isPaused() || passes.started() !== startedAtRequest) {
          if (!pendingRequests.has(key)) {
            pendingRequests.set(key, request)
          }
        }
      }
    })
    .catch((error: unknown) => {
      incompleteHeals.add(key)
      console.warn('[codex-account-history] Indexing shared history failed:', error)
    })
    .finally(() => {
      hostHealsByPendingDir.delete(key)
      resumeHostCodexIndexHeals()
    })
  hostHealsByPendingDir.set(key, task)
}

export const _internals = {
  waitForHeals: async (): Promise<void> => {
    while (hostHealsByPendingDir.size) {
      await Promise.all(hostHealsByPendingDir.values())
    }
  },
  reset: (): void => {
    stopping = false
    hostHealsByPendingDir.clear()
    pendingRequests.clear()
    incompleteHeals.clear()
  }
}
