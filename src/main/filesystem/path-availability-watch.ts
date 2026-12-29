import type { Stats } from 'node:fs'
import { stat } from 'node:fs/promises'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { spawnWorkerThread } from '../worker-threads/worker-thread-spawn'

export function isUnavailablePathError(error: unknown): boolean {
  const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
  return isDefinitiveAbsence(error) || code === 'ENODEV' || code === 'ENXIO' || code === 'ESTALE'
}

type Request = { ready: () => void; accepts: (stats: Stats) => boolean }
type PendingPath = {
  path: string
  requests: Set<Request>
  checking: boolean
  nextProbe: number
}

const PROBE_INTERVAL_MS = 5_000
// Shorter than the interval, so a check a few ms after its round is not left out of the next one.
const MIN_PATH_DELAY_MS = PROBE_INTERVAL_MS / 2
// A hung look cannot be canceled: it keeps its thread until it answers.
const MAX_OUTSTANDING_PROBES = 8
const LOOK_HUNG_MS = 1_000
// statSync blocks only the thread it runs on; an async stat would hold one of the app's four file threads.
const LOOK_SOURCE = `const { parentPort } = require('node:worker_threads'), { statSync } = require('node:fs')
parentPort.on('message', (path) => {
  let found = true
  try { statSync(path) } catch { found = false }
  parentPort.postMessage(found)
})`
const MAX_QUEUE_VISITS = 32
const pendingByPath = new Map<string, PendingPath>()
const signaledPaths = new Set<PendingPath>()
let backstop: ReturnType<typeof setTimeout> | undefined
let immediateBackstop = false
let checksInFlight = 0
let idleLooker: ReturnType<typeof spawnWorkerThread> | undefined
let lastLook: Promise<unknown> = Promise.resolve()

/** One look at a time, on its own thread: a hung one keeps nothing that file reads or Git scans need. */
function pathAnswers(path: string): Promise<boolean> {
  const look = lastLook.then(() => {
    const looker =
      idleLooker ?? spawnWorkerThread(LOOK_SOURCE, { eval: true, name: 'orca-missing-path-look' })
    idleLooker = undefined
    looker.unref()
    return new Promise<boolean>((resolve, reject) => {
      looker.once('error', reject)
      looker.once('message', (found: boolean) => {
        looker.off('error', reject)
        if (idleLooker) {
          void looker.terminate()
        } else {
          idleLooker = looker
        }
        resolve(found)
      })
      looker.postMessage(path)
    })
  })
  lastLook = withTimeout(look, LOOK_HUNG_MS, false)
  return look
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
    const stats = (await pathAnswers(entry.path)) ? await stat(entry.path).catch(() => null) : null
    entry.nextProbe = Date.now() + MIN_PATH_DELAY_MS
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
    removeRequest(entry)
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

function removeRequest(entry: PendingPath, request?: Request): void {
  if (request) {
    entry.requests.delete(request)
  }
  // Kept while its look hangs, so asking for the same path again starts no second one.
  if (entry.checking || entry.requests.size > 0 || pendingByPath.get(entry.path) !== entry) {
    return
  }
  pendingByPath.delete(entry.path)
  signaledPaths.delete(entry)
  if (pendingByPath.size === 0) {
    clearTimeout(backstop)
    backstop = undefined
    void idleLooker?.terminate()
    idleLooker = undefined
  }
}

/** Looks for a missing path every few seconds until `accepts` agrees. */
export function watchForPathAvailability(
  path: string,
  ready: () => void,
  accepts: (stats: Stats) => boolean = () => true
): () => void {
  const entry = pendingByPath.get(path) ?? {
    path,
    requests: new Set<Request>(),
    checking: false,
    nextProbe: 0
  }
  pendingByPath.set(path, entry)
  const request = { ready, accepts }
  entry.requests.add(request)
  enqueueProbe(entry)
  return () => removeRequest(entry, request)
}
