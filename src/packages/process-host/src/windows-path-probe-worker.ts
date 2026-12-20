import { lstat, stat } from 'node:fs/promises'
import { Worker } from 'node:worker_threads'

export const DEFAULT_MAX_CONCURRENT_PROBES = 8

const MAX_IDLE_WORKERS = 1
const IDLE_WORKER_TTL_MS = 30_000
// Cap V8 CodeRange (matching worker-thread-spawn.ts) so probe workers never exhaust ulimit -v hosts.
const PROBE_WORKER_RESOURCE_LIMITS = {
  codeRangeSizeMb: 64,
  maxYoungGenerationSizeMb: 8,
  maxOldGenerationSizeMb: 64
}

// Run statSync/lstatSync on the worker's own OS thread so stalled Windows PATH shares use 0 libuv pool slots.
const PROBE_WORKER_SOURCE = `
'use strict'
const { lstatSync, statSync } = require('node:fs')
const { parentPort } = require('node:worker_threads')
function isFileSync(filePath) {
  try {
    return statSync(filePath).isFile()
  } catch (error) {
    const code = error && typeof error === 'object' ? error.code : undefined
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return false
    }
    try {
      return !lstatSync(filePath).isDirectory()
    } catch {
      return false
    }
  }
}
parentPort?.on('message', (message) => {
  parentPort.postMessage({ id: message.id, exists: isFileSync(message.filePath) })
})
`

type ProbeWaiter = {
  cancelled: boolean
  grant: (acquired: boolean) => void
}

export type ProbeBudget = {
  active: number
  waiters: ProbeWaiter[]
}

export type IsolatedProbeHandle = {
  promise: Promise<boolean>
  markTimedOut: () => void
}

type IdleWorkerEntry = {
  worker: Worker
  idleTimer: ReturnType<typeof setTimeout>
}

const idleWorkers: IdleWorkerEntry[] = []
const busyWorkers = new Set<Worker>()
let poolGeneration = 0
let nextProbeId = 1

export function createProbeBudget(): ProbeBudget {
  return { active: 0, waiters: [] }
}

export function cancelProbeBudgetWaiters(budget: ProbeBudget): void {
  const pending = budget.waiters.splice(0)
  for (const waiter of pending) {
    waiter.cancelled = true
    waiter.grant(false)
  }
}

export function acquireProbeSlot(
  budget: ProbeBudget,
  maxConcurrent: number
): { promise: Promise<boolean>; cancel: () => void } {
  const limit = Math.max(1, maxConcurrent)
  if (budget.active < limit) {
    budget.active += 1
    return { promise: Promise.resolve(true), cancel: () => {} }
  }
  let waiter!: ProbeWaiter
  const promise = new Promise<boolean>((resolve) => {
    waiter = { cancelled: false, grant: resolve }
    budget.waiters.push(waiter)
  })
  const cancel = (): void => {
    if (waiter.cancelled) {
      return
    }
    waiter.cancelled = true
    const index = budget.waiters.indexOf(waiter)
    if (index !== -1) {
      budget.waiters.splice(index, 1)
    }
    waiter.grant(false)
  }
  return { promise, cancel }
}

export function releaseProbeSlot(budget: ProbeBudget, maxConcurrent: number): void {
  const limit = Math.max(1, maxConcurrent)
  budget.active = Math.max(0, budget.active - 1)
  while (budget.active < limit && budget.waiters.length > 0) {
    const next = budget.waiters.shift()
    if (next && !next.cancelled) {
      budget.active += 1
      next.grant(true)
      return
    }
  }
}

async function fallbackIsFileAsync(filePath: string): Promise<boolean> {
  try {
    return (await stat(filePath)).isFile()
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? error.code : undefined
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return false
    }
    return lstat(filePath)
      .then((stats) => !stats.isDirectory())
      .catch(() => false)
  }
}

function takeIdleWorker(): Worker | null {
  while (idleWorkers.length > 0) {
    const entry = idleWorkers.pop()
    if (!entry) {
      return null
    }
    clearTimeout(entry.idleTimer)
    if (entry.worker.threadId !== -1) {
      return entry.worker
    }
  }
  return null
}

function returnOrTerminateWorker(worker: Worker, generation: number, reusable: boolean): void {
  if (!reusable || generation !== poolGeneration || idleWorkers.length >= MAX_IDLE_WORKERS) {
    worker.unref()
    void worker.terminate()
    return
  }
  worker.unref()
  const idleTimer = setTimeout(() => {
    const index = idleWorkers.findIndex((entry) => entry.worker === worker)
    if (index !== -1) {
      idleWorkers.splice(index, 1)
      void worker.terminate()
    }
  }, IDLE_WORKER_TTL_MS)
  idleTimer.unref?.()
  idleWorkers.push({ worker, idleTimer })
}

function createProbeWorker(): Worker {
  const worker = new Worker(PROBE_WORKER_SOURCE, {
    eval: true,
    execArgv: [],
    resourceLimits: PROBE_WORKER_RESOURCE_LIMITS
  })
  worker.unref()
  return worker
}

export function probeFileInWorker(filePath: string): IsolatedProbeHandle {
  const generation = poolGeneration
  let worker = takeIdleWorker()
  if (!worker) {
    try {
      worker = createProbeWorker()
    } catch {
      return { promise: fallbackIsFileAsync(filePath), markTimedOut: () => {} }
    }
  }
  const activeWorker = worker
  const probeId = nextProbeId
  nextProbeId += 1
  busyWorkers.add(activeWorker)
  activeWorker.ref()

  let timedOut = false
  let settled = false

  const promise = new Promise<boolean>((resolve) => {
    const finish = (exists: boolean, alive: boolean): void => {
      if (settled) {
        return
      }
      settled = true
      activeWorker.off('message', onMessage)
      activeWorker.off('error', onError)
      activeWorker.off('exit', onExit)
      busyWorkers.delete(activeWorker)
      returnOrTerminateWorker(activeWorker, generation, alive && !timedOut)
      resolve(exists)
    }

    const onMessage = (message: { id?: number; exists?: boolean }): void => {
      if (message.id !== probeId) {
        return
      }
      finish(Boolean(message.exists), true)
    }

    const onError = (): void => {
      finish(false, false)
    }

    const onExit = (): void => {
      finish(false, false)
    }

    activeWorker.on('message', onMessage)
    activeWorker.once('error', onError)
    activeWorker.once('exit', onExit)
    try {
      activeWorker.postMessage({ id: probeId, filePath })
    } catch {
      finish(false, false)
    }
  })

  return {
    promise,
    markTimedOut: () => {
      timedOut = true
      activeWorker.unref()
    }
  }
}

export function disposeProbeWorkers(): void {
  poolGeneration += 1
  const existing = idleWorkers.splice(0)
  for (const entry of existing) {
    clearTimeout(entry.idleTimer)
    void entry.worker.terminate()
  }
}
