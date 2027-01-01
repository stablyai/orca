import { createRuntimePipeTransport, RUNTIME_IPC_PIPES } from '#shared/runtime/runtime-ipc-pipes'
import { rm } from 'node:fs/promises'
import { basename, dirname, resolve } from 'node:path'
import type { Worker } from 'node:worker_threads'
import { stringifyStructuredJson } from '#shared/runtime/structured-json-codec'
import { createBackendChildIpcParent } from '../backend/backend-ipc-port'
import { installFatalSignalListenerGuard } from '../crash-reporting/fatal-signal-listener-guard'
import { scheduleCompileCacheRelease } from '../startup/compile-cache-release'
import { stripElectronJsFlagsFromExecArgv } from '../worker-threads/strip-electron-js-flags'
import { stripInternalCompileCacheEnv } from '#shared/runtime/internal-compile-cache-env'
import { sampleUtilityWorkerHeaps } from './utility-worker-heap-sampler'
import { resolveBundledBunAotWorkerPath } from '../worker-threads/worker-thread-entry-path'
import { spawnWorkerThread } from '../worker-threads/worker-thread-spawn'
import {
  setUtilityWorkerHostLoadedToken,
  setWorkerLargeSendLog,
  redirectUtilityWorkerConsole
} from '../worker-threads/worker-send-ledger'
import {
  UTILITY_WORKER_RELAY_EXPIRED,
  UTILITY_WORKER_RELAY_HOLD_LIMIT_MS,
  UtilityWorkerRelayBudget
} from './utility-worker-relay-budget'
import {
  UTILITY_WORKER_MESSAGE_CHUNK_BYTES,
  type UtilityWorkerFailure,
  type UtilityWorkerHostEvent,
  type UtilityWorkerHostRequest,
  type UtilityWorkerPort,
  type UtilityWorkerPortEvent,
  type UtilityWorkerPortRequest
} from './utility-worker-host-protocol'

installFatalSignalListenerGuard()
stripElectronJsFlagsFromExecArgv()
stripInternalCompileCacheEnv()
scheduleCompileCacheRelease()

type WorkerPort = UtilityWorkerPort<UtilityWorkerPortRequest>

type UtilityParentPort = {
  on(
    event: 'message',
    listener: (event: { data: UtilityWorkerHostRequest; ports: WorkerPort[] }) => void
  ): unknown
  postMessage(message: UtilityWorkerHostEvent): void
}
// Electron sets process.parentPort; Bun AOT (`orca-runtime`) talks over child_process IPC.
const isIpcParent = !process.parentPort
const pipes = isIpcParent && process.argv[2] === RUNTIME_IPC_PIPES
if (pipes) {
  redirectUtilityWorkerConsole()
}
const transport = pipes ? createRuntimePipeTransport(process.stdin, process.stdout) : undefined
const parent: UtilityParentPort | undefined =
  process.parentPort ??
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: createBackendChildIpcParent implements UtilityParentPort over multiplexed IPC.
  (createBackendChildIpcParent(transport) as UtilityParentPort | undefined)
if (!parent) {
  throw new Error('The worker host must run as an Electron utility process or IPC child')
}

const LOADED = 'orca-hosted-worker-loaded'
if (isIpcParent) {
  setUtilityWorkerHostLoadedToken(LOADED)
}
const control = parent
const workers = new Map<number, Worker>()
const ports = new Map<number, WorkerPort>()
const heaps = sampleUtilityWorkerHeaps(workers, (report) =>
  control.postMessage({ type: 'heap', report })
)

function failure(error: unknown): UtilityWorkerFailure {
  const value = error instanceof Error ? error : new Error(String(error))
  const code = 'code' in value && typeof value.code === 'string' ? value.code : undefined
  return { name: value.name, message: value.message, ...(code ? { code } : {}) }
}

/**
 * Runs the entry with its posts already v8-serialized and their buffers moved, not cloned, so this
 * thread forwards bytes instead of decoding and re-encoding every reply. Patched before the entry
 * loads, so its own send ledger still sees the original message.
 */
function hostedEntrySource(filename: string): string {
  return `const { parentPort } = require('node:worker_threads')
const { serialize } = require('node:v8')
const post = parentPort.postMessage.bind(parentPort)
Object.defineProperty(parentPort, 'postMessage', {
  configurable: true,
  writable: true,
  value: (message) => {
    const bytes = serialize(message)
    const owned = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
    post(bytes, owned ? [bytes.buffer] : [])
  }
})
require(${JSON.stringify(filename)})
post(${JSON.stringify(LOADED)})`
}

function relay(id: number, bytes: Uint8Array, seq?: number): void {
  const port = ports.get(id)
  if (!port) {
    return
  }
  if (isIpcParent) {
    const json = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8')
    for (let start = 0; start < json.length; start += UTILITY_WORKER_MESSAGE_CHUNK_BYTES) {
      const end = Math.min(start + UTILITY_WORKER_MESSAGE_CHUNK_BYTES, json.length)
      const more = end < json.length
      send(port, {
        type: 'json-message',
        json: json.slice(start, end),
        more,
        ...(seq === undefined ? {} : { seq })
      })
    }
    return
  }
  for (let start = 0; start < bytes.byteLength; start += UTILITY_WORKER_MESSAGE_CHUNK_BYTES) {
    const end = Math.min(start + UTILITY_WORKER_MESSAGE_CHUNK_BYTES, bytes.byteLength)
    const view = bytes.subarray(start, end)
    // A view clones its whole backing buffer (the shared pool for small ones), so copy partial views.
    const chunk =
      view.byteOffset === 0 && view.byteLength === view.buffer.byteLength
        ? view
        : new Uint8Array(view)
    const more = end < bytes.byteLength
    send(port, { type: 'message', bytes: chunk, more, ...(seq === undefined ? {} : { seq }) })
  }
}

const budget = new UtilityWorkerRelayBudget(relay, (id) => {
  const message = `worker reply waited ${UTILITY_WORKER_RELAY_HOLD_LIMIT_MS / 1000} s for main to consume earlier replies`
  const port = ports.get(id)
  if (port) {
    send(port, { type: 'error', error: { name: UTILITY_WORKER_RELAY_EXPIRED, message } })
  }
  void workers.get(id)?.terminate()
})

function send(port: WorkerPort, event: UtilityWorkerPortEvent): void {
  port.postMessage(event)
}

function interruptedTranscriptPath(
  request: Extract<UtilityWorkerHostRequest, { type: 'spawn' }>
): string | undefined {
  const data = request.workerData
  if (
    request.backendOwned &&
    request.name === 'orca-claude-rewind-transcript' &&
    data &&
    typeof data === 'object' &&
    'temporaryPath' in data &&
    typeof data.temporaryPath === 'string' &&
    'destinationDirectory' in data &&
    typeof data.destinationDirectory === 'string' &&
    resolve(dirname(data.temporaryPath)) === resolve(data.destinationDirectory) &&
    /^conversation\.jsonl\.\d+\.\d+\.[a-f0-9]*\.tmp$/.test(basename(data.temporaryPath))
  ) {
    return data.temporaryPath
  }
  return undefined
}

function host(
  request: Extract<UtilityWorkerHostRequest, { type: 'spawn' }>,
  port: WorkerPort
): void {
  let worker: ReturnType<typeof spawnWorkerThread>
  const bundledPath = isIpcParent ? resolveBundledBunAotWorkerPath(request.filename) : null
  try {
    if (request.largeSendLog) {
      setWorkerLargeSendLog(request.largeSendLog)
    }
    if (isIpcParent) {
      if (!bundledPath) {
        throw new Error(`Unsupported Bun AOT utility worker entry: ${basename(request.filename)}`)
      }
      // Bun 1.5 AOT forbids eval workers from requiring AOT-compiled $bunfs modules; spawn directly.
      worker = spawnWorkerThread(bundledPath, {
        name: request.name,
        workerData: request.workerData,
        execArgv: []
      })
    } else {
      worker = spawnWorkerThread(hostedEntrySource(request.filename), {
        eval: true,
        name: request.name,
        workerData: request.workerData,
        execArgv: []
      })
    }
  } catch (error) {
    send(port, { type: 'error', error: failure(error) })
    send(port, { type: 'exit', code: 1 })
    return
  }
  const { id } = request
  if (request.relayBudgetBytes !== undefined) {
    budget.setWorkerLimit(id, request.relayBudgetBytes)
  }
  ports.set(id, port)
  if (isIpcParent) {
    worker.on('message', (message: unknown) => {
      if (message === LOADED) {
        budget.after(id, () => send(port, { type: 'loaded' }))
        return
      }
      const encoded = Buffer.from(stringifyStructuredJson(message), 'utf8')
      budget.offer(id, encoded)
    })
  } else {
    // Everything but replies waits behind this worker's own held replies, never another worker's.
    worker.on('message', (bytes: Uint8Array | typeof LOADED) =>
      bytes === LOADED
        ? budget.after(id, () => send(port, { type: 'loaded' }))
        : budget.offer(id, bytes)
    )
  }
  workers.set(id, worker)
  heaps.workersChanged()
  worker.on('error', (error) => {
    if (!shuttingDown) {
      budget.after(id, () => send(port, { type: 'error', error: failure(error) }))
    }
  })
  const temporaryPath = interruptedTranscriptPath(request)
  // The consumer closes the port once it reads this, so the frame is never cut off.
  worker.once('exit', (code) => {
    workers.delete(id)
    // Publication renames the staging file before replying. A dead backend cannot clean up leftovers.
    if (temporaryPath) {
      void rm(temporaryPath, { force: true }).catch(() => {})
    }
    if (shuttingDown) {
      return
    }
    heaps.workersChanged()
    budget.after(id, () => {
      budget.forget(id)
      ports.delete(id)
      send(port, { type: 'exit', code })
    })
  })
  port.on('message', ({ data }) => {
    if (data.type === 'post') {
      worker.postMessage(data.message)
    } else if (data.type === 'terminate') {
      void worker.terminate()
    }
  })
  // The consumer is gone (main retired it or itself died); nothing can read this worker's replies.
  port.on('close', () => {
    // After its exit the port is already gone; releasing then would mark a finished worker forever.
    if (ports.delete(id)) {
      budget.release(id)
    }
    void worker.terminate()
  })
  port.start()
}

parent.on('message', ({ data, ports: transferred }) => {
  if (data.type === 'budget') {
    budget.setLimit(data.bytes)
    return
  }
  if (data.type === 'ack') {
    if ('seqs' in data) {
      budget.ackBatch(data.seqs)
    } else {
      budget.ack(data.seq)
    }
    return
  }
  const port = transferred[0]
  if (port && data.backendOwned) {
    // A timed-out handoff closes its port without ever authorizing a transcript write.
    let started = false
    port.on('message', (event) => {
      if (!started && event.data.type === 'start') {
        started = true
        host(data, port)
      }
    })
    port.start()
  } else if (port) {
    host(data, port)
  }
})
let shuttingDown = false
parent.postMessage({ type: 'ready' })
if (isIpcParent) {
  const shutdownHost = (signal: NodeJS.Signals): void => {
    if (shuttingDown) {
      return
    }
    shuttingDown = true
    const exitCode = signal === 'SIGINT' ? 130 : 143
    const deadline = setTimeout(() => process.exit(exitCode), 1_000)
    deadline.unref?.()
    void Promise.allSettled([...workers.values()].map((worker) => worker.terminate())).finally(
      () => {
        clearTimeout(deadline)
        process.exit(exitCode)
      }
    )
  }
  transport?.on('disconnect', () => shutdownHost('SIGTERM'))
  process.on('SIGTERM', () => shutdownHost('SIGTERM'))
  process.on('SIGINT', () => shutdownHost('SIGINT'))
}
