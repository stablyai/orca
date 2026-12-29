import type { Stats } from 'node:fs'
import { stat } from 'node:fs/promises'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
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
  checking: boolean
  nextProbe: number
  lastTook: number
}

const PROBE_INTERVAL_MS = 1_000
// Shorter than the interval, so a check a few ms after its round is not left out of the next one.
const MIN_PATH_DELAY_MS = PROBE_INTERVAL_MS / 2
// A dead network path can hold its stat for many seconds, so it is asked less often.
// One slow look can also mean that this process or its file threads were busy.
const SLOW_PROBE_BACKOFF = 10
const MAX_PATH_DELAY_MS = 60_000
// Outstanding stats cannot be canceled.
const MAX_OUTSTANDING_PROBES = 16
const MAX_QUEUE_VISITS = 32
const pendingByPath = new Map<string, PendingPath>()
const signaledPaths = new Set<PendingPath>()
let backstop: ReturnType<typeof setTimeout> | undefined
let immediateBackstop = false
let checksInFlight = 0

function enqueueProbe(entry: PendingPath): void {
  entry.nextProbe = 0
  signaledPaths.add(entry)
  armBackstop(0)
}

async function probe(entry: PendingPath): Promise<void> {
  entry.checking = true
  checksInFlight++
  try {
    const stats = await withBackgroundWorktreeFsSlot(
      async () => {
        const startedAt = Date.now()
        const found = await stat(entry.path).catch(() => null)
        const endedAt = Date.now()
        const took = endedAt - startedAt
        const slowMs = Math.min(took, entry.lastTook) * SLOW_PROBE_BACKOFF
        entry.lastTook = took
        entry.nextProbe = endedAt + Math.min(MAX_PATH_DELAY_MS, Math.max(MIN_PATH_DELAY_MS, slowMs))
        return found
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
    const run = (entry: PendingPath): void => {
      signaledPaths.delete(entry)
      if (!entry.checking && entry.nextProbe <= now) {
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
      visited < maxVisits && checksInFlight < MAX_OUTSTANDING_PROBES;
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
  if (pendingByPath.size === 0) {
    clearTimeout(backstop)
    backstop = undefined
  }
}

/** Looks for a missing path every second until `accepts` agrees. */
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
    lastTook: 0
  }
  pendingByPath.set(path, entry)
  const request = { ready, accepts }
  entry.requests.add(request)
  enqueueProbe(entry)
  return () => removeRequest(entry, request)
}
