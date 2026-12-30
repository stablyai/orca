import { basename, dirname, join } from 'node:path'
import { existsSync, mkdirSync, renameSync } from 'node:fs'
import { lstat, readdir } from 'node:fs/promises'
import { removeHostTree } from '../../filesystem/host-tree-removal'
import { deleteFishHistoryFile, resolveFishHistoryDir } from './fish-history-session'
import { readHistoryMeta, readHistoryMetaAsync } from './terminal-history'
import {
  getHistoryRoot,
  listWslHistoryRoots,
  listWslHistoryRootsAsync,
  PENDING_DELETE_DIR_NAME
} from './terminal-history-paths'
import { hashWorktreeId } from './terminal-history-id'
import {
  deleteWslFishHistoryFile,
  type WslFishHistoryDeletion
} from '../../wsl/history/wsl-fish-history-cleanup'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { deferUntilWslDistroRunning } from '../../wsl/discovery/wsl-background-distro-gate'
import { errorMessage } from '../../../shared/errors/error-message'

const pendingHistoryTreeRemovals = new Map<string, Promise<void>>()
export const MAX_PENDING_HISTORY_TREE_REMOVALS = 64
// Retry transient failures such as Windows EBUSY without polling a stuck tree indefinitely.
export const HISTORY_TREE_REMOVAL_RETRY_DELAYS_MS = [30_000, 120_000]
const historyTreeRemovalAttempts = new Map<string, number>()
const historyTreeRemovalRetryTimers = new Map<string, ReturnType<typeof setTimeout>>()
const wslDistroByTombstone = new Map<string, string>()
// Stopped distros retain tombstones without holding admission slots.
const tombstonesAwaitingWslDistro = new Set<string>()
// A fish history that couldn't be deleted: once out of retries, a refill must not start it over in this run.
const tombstonesLeftForNextStart = new Set<string>()
// Waiting fish retries hold no admission slot, or one failing distro blocks every other cleanup.
const fishRetriesWaiting = new Set<string>()

type HistoryRemovalQueue = { names: string[]; refill: Promise<void> | null }
// Keep enumerated names so a backlog needs a handful of directory reads, not one per removal.
const historyRemovalQueues = new Map<string, HistoryRemovalQueue>()

function historyRemovalQueueFor(historyRoot: string): HistoryRemovalQueue {
  const existing = historyRemovalQueues.get(historyRoot)
  if (existing) {
    return existing
  }
  const queue: HistoryRemovalQueue = { names: [], refill: null }
  historyRemovalQueues.set(historyRoot, queue)
  return queue
}

function historyTreeRemovalsAtCapacity(): boolean {
  return (
    pendingHistoryTreeRemovals.size +
      historyTreeRemovalRetryTimers.size -
      fishRetriesWaiting.size >=
    MAX_PENDING_HISTORY_TREE_REMOVALS
  )
}

function isHistoryTreeRemovalTracked(dir: string): boolean {
  return (
    pendingHistoryTreeRemovals.has(dir) ||
    historyTreeRemovalRetryTimers.has(dir) ||
    tombstonesAwaitingWslDistro.has(dir) ||
    tombstonesLeftForNextStart.has(dir)
  )
}

function admitQueuedHistoryTreeRemovals(historyRoot: string, queue: HistoryRemovalQueue): void {
  const pendingRoot = getPendingDeleteRoot(historyRoot)
  const wslDistro = wslDistroForHistoryRoot(historyRoot)
  while (!historyTreeRemovalsAtCapacity()) {
    const name = queue.names.pop()
    if (name === undefined) {
      return
    }
    // removeHostTree tolerates names removed since enumeration.
    scheduleHistoryTreeRemoval(join(pendingRoot, name), wslDistro)
  }
}

function refillHistoryRemovalQueue(historyRoot: string, queue: HistoryRemovalQueue): Promise<void> {
  if (queue.refill) {
    return queue.refill
  }
  const pendingRoot = getPendingDeleteRoot(historyRoot)
  // A removal can finish during readdir; exclude it even after its tracking entry disappears.
  const removalsUnderWay = new Set(pendingHistoryTreeRemovals.keys())
  queue.refill = readTombstoneNames(historyRoot).then((names) => {
    if (historyRemovalQueues.get(historyRoot) !== queue) {
      return
    }
    queue.refill = null
    try {
      queue.names = names.filter((name) => {
        const dir = join(pendingRoot, name)
        return !removalsUnderWay.has(dir) && !isHistoryTreeRemovalTracked(dir)
      })
      admitQueuedHistoryTreeRemovals(historyRoot, queue)
    } catch (err) {
      // Background callers do not await this promise; report failures without rejecting.
      console.warn(`[pty:history] Failed to queue pending history removals: ${errorMessage(err)}`)
    }
  })
  return queue.refill
}

async function readTombstoneNames(historyRoot: string): Promise<string[]> {
  try {
    return await readdir(getPendingDeleteRoot(historyRoot))
  } catch (err) {
    // Missing roots are normal; other errors can strand tombstones until a later refill.
    const code = err && typeof err === 'object' && 'code' in err ? String(err.code) : ''
    if (code !== 'ENOENT') {
      console.warn(
        `[pty:history] Failed to read pending history removals for ${historyRoot}: ${errorMessage(err)}`
      )
    }
    return []
  }
}

function replenishHistoryTreeRemovals(historyRoot: string): void {
  const queue = historyRemovalQueueFor(historyRoot)
  admitQueuedHistoryTreeRemovals(historyRoot, queue)
  // Offer freed slots to sibling roots that hit the shared admission cap.
  for (const [otherRoot, otherQueue] of historyRemovalQueues) {
    if (otherQueue !== queue) {
      admitQueuedHistoryTreeRemovals(otherRoot, otherQueue)
    }
  }
  if (queue.names.length === 0 && !historyTreeRemovalsAtCapacity()) {
    void refillHistoryRemovalQueue(historyRoot, queue)
  }
}

function wslDistroForHistoryRoot(historyRoot: string): string | undefined {
  return basename(dirname(historyRoot)) === 'terminal-history-wsl'
    ? basename(historyRoot)
    : undefined
}

function getPendingDeleteRoot(historyRoot: string): string {
  return join(historyRoot, PENDING_DELETE_DIR_NAME)
}

function historyRootForTombstone(dir: string): string {
  return dirname(dirname(dir))
}

// Rename first so the caller never recursively walks the live tree.
function tombstoneHistoryTree(dir: string, historyRoot: string): string | null {
  if (!existsSync(dir)) {
    return null
  }
  const pendingRoot = getPendingDeleteRoot(historyRoot)
  try {
    if (!existsSync(pendingRoot)) {
      mkdirSync(pendingRoot, { recursive: true })
    }
    const tombstone = join(
      pendingRoot,
      `${basename(dir)}.${Date.now()}.${Math.random().toString(16).slice(2)}`
    )
    renameSync(dir, tombstone)
    return tombstone
  } catch (err) {
    console.warn(`[pty:history] Failed to tombstone history dir: ${errorMessage(err)}`)
    // Never remove the live path asynchronously: a recreated worktree may already own it.
    return null
  }
}

/** Every WSL terminal creates its live folder before it gets the session name. */
function fishDeletionOf(tombstone: string): WslFishHistoryDeletion {
  const [hash, deletedAt] = basename(tombstone).split('.')
  const liveDir = join(historyRootForTombstone(tombstone), hash)
  return { deletedAtMs: Number(deletedAt), recreated: () => mayExist(liveDir) }
}

async function mayExist(path: string): Promise<boolean> {
  return lstat(path).then(
    () => true,
    (err: unknown) => !isDefinitiveAbsence(err)
  )
}

async function removeHistoryTreeExceptMeta(dir: string): Promise<void> {
  const names = await readdir(dir)
  await Promise.all(
    names.filter((name) => name !== 'meta.json').map((name) => removeHostTree(join(dir, name)))
  )
}

/** False when out of retries. */
function scheduleHistoryTreeRemovalRetry(dir: string): boolean {
  const attempt = historyTreeRemovalAttempts.get(dir) ?? 0
  const retryDelayMs = HISTORY_TREE_REMOVAL_RETRY_DELAYS_MS[attempt]
  if (retryDelayMs === undefined) {
    // Keep the tombstone on disk for a later startup drain.
    historyTreeRemovalAttempts.delete(dir)
    wslDistroByTombstone.delete(dir)
    return false
  }
  historyTreeRemovalAttempts.set(dir, attempt + 1)
  const timer = setTimeout(() => {
    historyTreeRemovalRetryTimers.delete(dir)
    fishRetriesWaiting.delete(dir)
    scheduleHistoryTreeRemoval(dir)
  }, retryDelayMs)
  timer.unref?.()
  historyTreeRemovalRetryTimers.set(dir, timer)
  return true
}

function scheduleHistoryTreeRemoval(dir: string, wslDistro?: string): void {
  if (pendingHistoryTreeRemovals.has(dir) || tombstonesAwaitingWslDistro.has(dir)) {
    return
  }
  if (historyTreeRemovalsAtCapacity()) {
    return
  }
  const pendingRetry = historyTreeRemovalRetryTimers.get(dir)
  if (pendingRetry) {
    return
  }
  if (wslDistro) {
    wslDistroByTombstone.set(dir, wslDistro)
  }
  let removalSucceeded = false
  let awaitingDistro = false
  let fishFailed = false
  const cleanupDistro = wslDistroByTombstone.get(dir)
  const removal = (async () => {
    if (cleanupDistro) {
      const meta = await readHistoryMetaAsync(dir)
      if (meta?.fishSession) {
        const outcome = await deleteWslFishHistoryFile(
          cleanupDistro,
          meta.fishSession,
          fishDeletionOf(dir)
        ).catch(async (err: unknown) => {
          fishFailed = true
          // Only the record waits for a retry; missing fish must not keep the other history files.
          await removeHistoryTreeExceptMeta(dir)
          throw err
        })
        // meta.json is the only record of the guest-side file; retain it while its distro is stopped.
        awaitingDistro = outcome === 'distro-stopped'
        if (awaitingDistro) {
          return
        }
      }
    }
    await removeHostTree(dir)
  })()
    .then(() => {
      removalSucceeded = !awaitingDistro
      if (removalSucceeded) {
        historyTreeRemovalAttempts.delete(dir)
        wslDistroByTombstone.delete(dir)
      }
    })
    .catch((err: unknown) => {
      console.warn(`[pty:history] Failed to delete history dir: ${errorMessage(err)}`)
      const waiting = scheduleHistoryTreeRemovalRetry(dir)
      if (fishFailed) {
        ;(waiting ? fishRetriesWaiting : tombstonesLeftForNextStart).add(dir)
      }
    })
    .finally(() => {
      if (pendingHistoryTreeRemovals.get(dir) === removal) {
        pendingHistoryTreeRemovals.delete(dir)
      }
      if (awaitingDistro && cleanupDistro) {
        tombstonesAwaitingWslDistro.add(dir)
        deferUntilWslDistroRunning(cleanupDistro, `history-tombstone:${dir}`, () => {
          if (tombstonesAwaitingWslDistro.delete(dir)) {
            scheduleHistoryTreeRemoval(dir)
          }
        })
      }
      if (removalSucceeded || awaitingDistro || fishFailed) {
        replenishHistoryTreeRemovals(historyRootForTombstone(dir))
      }
    })
  pendingHistoryTreeRemovals.set(dir, removal)
}

/** Returns false if tombstoning fails; leave the live tree for a later GC pass. */
export function scheduleWorktreeHistoryTreeDeletion(dir: string, historyRoot: string): boolean {
  // Read metadata before renaming; fish stores its history outside this tree.
  const meta = readHistoryMeta(dir)
  const wslDistro = wslDistroForHistoryRoot(historyRoot)
  if (meta?.fishSession && !wslDistro) {
    // Old metadata lacks the spawn-time directory; fall back to this process's fish data dir.
    deleteFishHistoryFile(meta.fishSession, [
      ...(meta.fishHistoryDir ? [meta.fishHistoryDir] : []),
      resolveFishHistoryDir()
    ])
  }
  const tombstone = tombstoneHistoryTree(dir, historyRoot)
  if (!tombstone) {
    return false
  }
  scheduleHistoryTreeRemoval(tombstone, wslDistro)
  return true
}

/** Resolves after enumeration; admitted removals keep draining in the background. */
export function schedulePendingHistoryTreeRemovals(historyRoot: string): Promise<void> {
  return refillHistoryRemovalQueue(historyRoot, historyRemovalQueueFor(historyRoot))
}

export async function scheduleAllPendingHistoryTreeRemovals(): Promise<void> {
  const wslRoots = await listWslHistoryRootsAsync()
  await Promise.all([
    schedulePendingHistoryTreeRemovals(getHistoryRoot()),
    ...wslRoots.map((distroRoot) => schedulePendingHistoryTreeRemovals(distroRoot))
  ])
}

/** Tests only: prevent queued removals and retries from surviving fixture teardown. */
export function cancelPendingHistoryTreeRemovalRetries(): void {
  historyRemovalQueues.clear()
  // Held test removals must not leave the next test's flush waiting forever.
  pendingHistoryTreeRemovals.clear()
  for (const timer of historyTreeRemovalRetryTimers.values()) {
    clearTimeout(timer)
  }
  historyTreeRemovalRetryTimers.clear()
  historyTreeRemovalAttempts.clear()
  wslDistroByTombstone.clear()
  tombstonesAwaitingWslDistro.clear()
  tombstonesLeftForNextStart.clear()
  fishRetriesWaiting.clear()
}

/** Tests only: await admitted removals; production drains in the background. */
export async function flushPendingWorktreeHistoryDeletions(): Promise<void> {
  await scheduleAllPendingHistoryTreeRemovals()
  // Removals scheduled mid-batch must be included before returning.
  while (true) {
    for (const [root, queue] of historyRemovalQueues) {
      admitQueuedHistoryTreeRemovals(root, queue)
    }
    const outstanding = [
      ...pendingHistoryTreeRemovals.values(),
      ...[...historyRemovalQueues.values()].flatMap((queue) => (queue.refill ? [queue.refill] : []))
    ]
    if (outstanding.length === 0) {
      // Delayed retries are intentionally left to their timers.
      return
    }
    await Promise.all(outstanding)
  }
}

// Never recursively remove history on the caller's critical path.
export function deleteWorktreeHistoryDir(worktreeId: string): void {
  const worktreeHash = hashWorktreeId(worktreeId)
  const historyRoot = getHistoryRoot()
  try {
    if (scheduleWorktreeHistoryTreeDeletion(join(historyRoot, worktreeHash), historyRoot)) {
      console.log(`[pty:history] Scheduled history delete for worktree ${worktreeId}`)
    }
  } catch (err) {
    console.warn(`[pty:history] Failed to schedule history delete: ${errorMessage(err)}`)
  }

  try {
    for (const distroRoot of listWslHistoryRoots()) {
      scheduleWorktreeHistoryTreeDeletion(join(distroRoot, worktreeHash), distroRoot)
    }
  } catch (err) {
    console.warn(`[pty:history] Failed to schedule WSL history delete: ${errorMessage(err)}`)
  }
}
