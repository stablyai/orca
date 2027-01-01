import type { Stats } from 'node:fs'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { onSystemResume } from '../power/system-power-lifecycle'
import { spawnWorkerThread } from '../worker-threads/worker-thread-spawn'
import { forgetMissingGitPath } from '../workspaces/watchers/stat-worker/worktree-stat-client'

export function isUnavailablePathError(error: unknown): boolean {
  const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
  return isDefinitiveAbsence(error) || code === 'ENODEV' || code === 'ENXIO' || code === 'ESTALE'
}

type FoundPath = Pick<Stats, 'isDirectory' | 'isFile'>
type Request = { ready: () => void; accepts: (found: FoundPath) => boolean }
type PendingPath = {
  path: string
  requests: Set<Request>
  checking: boolean
  nextProbe: number
  lastTook: number
}

const PROBE_INTERVAL_MS = 1_000
const MAX_PROBE_INTERVAL_MS = 5_000
// Shorter than the interval, so a check a few ms after its round is not left out of the next one.
const MIN_PATH_DELAY_MS = PROBE_INTERVAL_MS / 2
// Two looks this slow in a row mean a dead network path; shorter ones can come from a busy computer.
const DEAD_LOOK_MS = 10_000
const DEAD_PATH_DELAY_MS = 60_000
// A hung look cannot be canceled: it keeps its thread until it answers.
const MAX_OUTSTANDING_PROBES = 8
// The next look does not wait longer than this for a slow one.
const LOOK_TURN_MS = 100
// statSync blocks only the thread it runs on; an async stat would hold one of the app's four file threads.
const LOOK_SOURCE = `const { parentPort } = require('node:worker_threads'), { statSync } = require('node:fs')
parentPort.on('message', (path) => {
  let kind = null
  try {
    const stats = statSync(path)
    kind = stats.isDirectory() ? 'directory' : stats.isFile() ? 'file' : 'other'
  } catch {}
  parentPort.postMessage(kind)
})`
const MAX_QUEUE_VISITS = 32
const pendingByPath = new Map<string, PendingPath>()
const signaledPaths = new Set<PendingPath>()
let backstop: ReturnType<typeof setTimeout> | undefined
let immediateBackstop = false
let checksInFlight = 0
let lastSignalAt = 0
const idleLookers = new Set<ReturnType<typeof spawnWorkerThread>>()
let lookTurn: Promise<unknown> = Promise.resolve()

function spawnLooker(): ReturnType<typeof spawnWorkerThread> {
  const looker = spawnWorkerThread(LOOK_SOURCE, { eval: true, name: 'orca-missing-path-look' })
  looker.unref()
  looker.on('error', (error) => console.warn('[filesystem] folder look failed', error))
  looker.once('exit', () => idleLookers.delete(looker))
  return looker
}

async function pathAnswers(path: string): Promise<FoundPath | null> {
  const looker = idleLookers.values().next().value ?? spawnLooker()
  idleLookers.delete(looker)
  return new Promise((resolve) => {
    const ended = (): void => resolve(null)
    looker.once('exit', ended)
    looker.once('message', (kind: string | null) => {
      looker.off('exit', ended)
      idleLookers.add(looker)
      resolve(
        kind === null
          ? null
          : { isDirectory: () => kind === 'directory', isFile: () => kind === 'file' }
      )
    })
    looker.postMessage(path)
  })
}

async function look(entry: PendingPath): Promise<FoundPath | null> {
  const startedAt = Date.now()
  // A signal during this look sets it to 0, which asks for one more look.
  entry.nextProbe = Infinity
  try {
    return await pathAnswers(entry.path)
  } finally {
    const endedAt = Date.now()
    const took = endedAt - startedAt
    const bothTook = Math.min(took, entry.lastTook)
    entry.lastTook = took
    if (entry.nextProbe !== 0) {
      entry.nextProbe =
        endedAt +
        (bothTook >= DEAD_LOOK_MS ? DEAD_PATH_DELAY_MS : Math.max(MIN_PATH_DELAY_MS, bothTook))
    }
  }
}

/** One look after the other, each on a thread that file reads and Git scans do not need. */
function lookInTurn(entry: PendingPath): Promise<FoundPath | null> {
  const { promise, resolve, reject } = Promise.withResolvers<FoundPath | null>()
  lookTurn = lookTurn.then(() => {
    const running = entry.requests.size > 0 ? look(entry) : Promise.resolve(null)
    running.then(resolve, reject)
    return withTimeout(running, LOOK_TURN_MS, null)
  })
  return promise
}

function enqueueProbe(entry: PendingPath): void {
  entry.nextProbe = 0
  signaledPaths.add(entry)
  armBackstop(0)
}

async function probe(entry: PendingPath): Promise<void> {
  entry.checking = true
  checksInFlight++
  try {
    const found = await lookInTurn(entry)
    if (found) {
      let isBack = false
      for (const request of entry.requests) {
        if (request.accepts(found)) {
          removeRequest(entry, request)
          if (!isBack) {
            isBack = true
            void forgetMissingGitPath(entry.path)
          }
          request.ready()
        }
      }
    }
  } finally {
    entry.checking = false
    const wasSaturated = checksInFlight === MAX_OUTSTANDING_PROBES
    checksInFlight--
    forgetIfDone(entry)
    if (wasSaturated || entry.nextProbe === 0) {
      armBackstop(0)
    }
  }
}

/** Every second for the first 30 s after a path went missing or a signal, then slower: most paths return soon or much later. */
function roundInterval(): number {
  const wait = (Date.now() - lastSignalAt) / 30
  return Math.min(MAX_PROBE_INTERVAL_MS, Math.max(PROBE_INTERVAL_MS, wait))
}

/** Ends even the long pause of a path that hung. */
export function lookForMissingPathsSoon(): void {
  lastSignalAt = Date.now()
  for (const entry of pendingByPath.values()) {
    entry.nextProbe = 0
  }
  armBackstop(0)
}
onSystemResume(lookForMissingPathsSoon)

function armBackstop(delay = roundInterval()): void {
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
          console.warn('[filesystem] path recovery failed', error)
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
  forgetIfDone(entry)
}

/** Kept while its look runs, so asking for the same path again starts no second one. */
function forgetIfDone(entry: PendingPath): void {
  if (entry.checking || entry.requests.size > 0 || pendingByPath.get(entry.path) !== entry) {
    return
  }
  pendingByPath.delete(entry.path)
  signaledPaths.delete(entry)
  if (pendingByPath.size === 0) {
    clearTimeout(backstop)
    backstop = undefined
    idleLookers.forEach((looker) => void looker.terminate())
    idleLookers.clear()
  }
}

/** Looks for a missing path every 1 to 5 seconds until `accepts` agrees. */
export function watchForPathAvailability(
  path: string,
  ready: () => void,
  accepts: (found: FoundPath) => boolean = () => true
): () => void {
  if (!pendingByPath.get(path)?.requests.size) {
    lastSignalAt = Date.now()
  }
  const entry = pendingByPath.get(path) ?? {
    path,
    requests: new Set<Request>(),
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
