// oxlint-disable orca-main-directory-watch-guard/no-main-fs-watch, main-directory-watch-guard/no-main-fs-watch -- Throwaway copy of the code on main, for comparison.
import { watch, type FSWatcher, type Stats } from 'node:fs'
import { stat } from 'node:fs/promises'
import { basename, dirname } from 'node:path'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { watchedDirectoryDeletionCheck } from '#shared/file-watch/windows-deleted-directory-watch'
import {
  BACKGROUND_WORKTREE_FS_PRIORITY,
  withBackgroundWorktreeFsSlot
} from '../lib/worktree-background-fs-semaphore'

export function isUnavailablePathError(error: unknown): boolean {
  const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
  return isDefinitiveAbsence(error) || code === 'ENODEV' || code === 'ENXIO' || code === 'ESTALE'
}

type Request = { ready: () => void; accepts: (stats: Stats) => boolean }
type PendingPath = {
  path: string
  requests: Set<Request>
  lifetime: AbortController
  releaseParent?: () => void
  checking: boolean
  nextProbe: number
  delay: number
}
type ParentWatch = { watch: FSWatcher; children: Map<string, Set<PendingPath>> }

// Some mounts cover existing directories without a directory event. Bound the shared stat backstop.
const PROBE_INTERVAL_MS = 5_000
const MAX_PATH_DELAY_MS = 60_000
const MAX_PROBES_PER_BATCH = 8
// Outstanding stats cannot be canceled. Keep a reserve for successors while earlier stats settle.
const MAX_OUTSTANDING_PROBES = 2 * MAX_PROBES_PER_BATCH
const MAX_QUEUE_VISITS = 32
const pendingByPath = new Map<string, PendingPath>()
const signaledPaths = new Set<PendingPath>()
const parentWatches = new Map<string, ParentWatch>()
let backstop: ReturnType<typeof setTimeout> | undefined
let immediateBackstop = false
let checksInFlight = 0

function enqueueProbe(entry: PendingPath): void {
  entry.nextProbe = 0
  signaledPaths.add(entry)
  armBackstop(0)
}

function parentWatch(parent: string): ParentWatch | undefined {
  const existing = parentWatches.get(parent)
  if (existing) {
    return existing
  }
  const children = new Map<string, Set<PendingPath>>()
  const isParentDeleted = watchedDirectoryDeletionCheck(parent)
  try {
    const nativeWatch = watch(parent, { persistent: false }, (type, name) => {
      if (isParentDeleted(type, name)) {
        // Closing ends libuv's re-arm loop; waiting paths re-arm on a surviving ancestor.
        releaseWatch()
        return
      }
      const affected = name === null ? children.values() : [children.get(name) ?? []]
      for (const entries of affected) {
        for (const entry of entries) {
          enqueueProbe(entry)
        }
      }
    })
    const current = { watch: nativeWatch, children }
    parentWatches.set(parent, current)
    const releaseWatch = (): void => {
      nativeWatch.close()
      if (parentWatches.get(parent) !== current) {
        return
      }
      parentWatches.delete(parent)
      for (const entries of children.values()) {
        for (const entry of entries) {
          entry.releaseParent = undefined
          enqueueProbe(entry)
        }
      }
      children.clear()
    }
    nativeWatch.on('error', releaseWatch)
    return current
  } catch {
    return undefined
  }
}

async function armParent(entry: PendingPath): Promise<void> {
  let child = entry.path
  for (let parent = dirname(child); parent !== child; parent = dirname(child)) {
    const exists = await stat(parent).then(
      (s) => s.isDirectory(),
      () => false
    )
    if (entry.requests.size === 0) {
      return
    }
    const watcher = exists ? parentWatch(parent) : undefined
    if (!watcher) {
      child = parent
      continue
    }
    const name = basename(child)
    const entries = watcher.children.get(name) ?? new Set<PendingPath>()
    entries.add(entry)
    watcher.children.set(name, entries)
    entry.releaseParent = () => {
      entries.delete(entry)
      if (entries.size === 0) {
        watcher.children.delete(name)
      }
      if (watcher.children.size === 0 && parentWatches.get(parent) === watcher) {
        parentWatches.delete(parent)
        watcher.watch.close()
      }
    }
    return
  }
}

async function probe(entry: PendingPath): Promise<void> {
  entry.checking = true
  checksInFlight++
  entry.nextProbe = Date.now() + entry.delay
  entry.delay = Math.min(MAX_PATH_DELAY_MS, entry.delay * 2)
  try {
    const stats = await withBackgroundWorktreeFsSlot(
      async () => {
        if (!entry.releaseParent) {
          await armParent(entry)
        }
        return entry.requests.size > 0 ? stat(entry.path).catch(() => null) : null
      },
      {
        signal: entry.lifetime.signal,
        priority: BACKGROUND_WORKTREE_FS_PRIORITY.background,
        scopeKey: entry.path
      }
    )
    if (stats) {
      for (const request of entry.requests) {
        if (request.accepts(stats)) {
          removeRequest(entry, request)
          request.ready()
        }
      }
    }
  } finally {
    entry.checking = false
    const wasSaturated = checksInFlight === MAX_OUTSTANDING_PROBES
    checksInFlight--
    if (wasSaturated) {
      armBackstop(0)
    }
  }
}

function armBackstop(delay = PROBE_INTERVAL_MS): void {
  if (backstop && delay === 0 && !immediateBackstop) {
    clearTimeout(backstop)
    backstop = undefined
  }
  if (backstop || pendingByPath.size === 0 || checksInFlight >= MAX_OUTSTANDING_PROBES) {
    return
  }
  immediateBackstop = delay === 0
  backstop = setTimeout(() => {
    backstop = undefined
    const now = Date.now()
    let admitted = 0
    const run = (entry: PendingPath): void => {
      signaledPaths.delete(entry)
      if (!entry.checking && entry.nextProbe <= now) {
        admitted++
        void probe(entry).catch((error) => {
          if (!entry.lifetime.signal.aborted) {
            console.warn('[filesystem] path recovery failed', error)
          }
        })
      }
      pendingByPath.delete(entry.path)
      pendingByPath.set(entry.path, entry)
    }
    const maxVisits = Math.min(MAX_QUEUE_VISITS, pendingByPath.size)
    for (
      let visited = 0;
      visited < maxVisits &&
      admitted < MAX_PROBES_PER_BATCH &&
      checksInFlight < MAX_OUTSTANDING_PROBES;
      visited++
    ) {
      const entry = signaledPaths.values().next().value ?? pendingByPath.values().next().value
      if (entry) {
        run(entry)
      }
    }
    armBackstop()
  }, delay)
  backstop.unref()
}

function removeRequest(entry: PendingPath, request: Request): void {
  entry.requests.delete(request)
  if (entry.requests.size > 0 || pendingByPath.get(entry.path) !== entry) {
    return
  }
  pendingByPath.delete(entry.path)
  signaledPaths.delete(entry)
  entry.lifetime.abort()
  entry.releaseParent?.()
  if (pendingByPath.size === 0) {
    clearTimeout(backstop)
    backstop = undefined
  }
}

/** Recheck a missing path on ancestor events, with a bounded backstop for silent remounts. */
export function watchForPathAvailability(
  path: string,
  ready: () => void,
  accepts: (stats: Stats) => boolean = () => true
): () => void {
  const entry = pendingByPath.get(path) ?? {
    path,
    requests: new Set<Request>(),
    lifetime: new AbortController(),
    checking: false,
    nextProbe: 0,
    delay: PROBE_INTERVAL_MS
  }
  pendingByPath.set(path, entry)
  const request = { ready, accepts }
  entry.requests.add(request)
  enqueueProbe(entry)
  return () => removeRequest(entry, request)
}
