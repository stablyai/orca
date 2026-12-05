import type { Worker } from 'node:worker_threads'
import { spawnWorkerThread } from '../worker-threads/worker-thread-spawn'
import { setWorkerLargeSendLog } from '../worker-threads/worker-send-ledger'
import {
  UTILITY_WORKER_RELAY_EXPIRED,
  UTILITY_WORKER_RELAY_HOLD_LIMIT_MS,
  UtilityWorkerRelayBudget
} from './utility-worker-relay-budget'
import {
  UTILITY_WORKER_MESSAGE_CHUNK_BYTES,
  type UtilityWorkerFailure,
  type UtilityWorkerHostRequest,
  type UtilityWorkerPort,
  type UtilityWorkerPortEvent,
  type UtilityWorkerPortRequest
} from './utility-worker-host-protocol'

const LOADED = 'orca-hosted-worker-loaded'
export type UtilityWorkerRelayPort = UtilityWorkerPort<UtilityWorkerPortRequest>
export type UtilityWorkerSpawnRequest = Extract<UtilityWorkerHostRequest, { type: 'spawn' }>

function failure(error: unknown): UtilityWorkerFailure {
  const value = error instanceof Error ? error : new Error(String(error))
  const code = 'code' in value && typeof value.code === 'string' ? value.code : undefined
  return { name: value.name, message: value.message, ...(code ? { code } : {}) }
}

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

/** Chunked, credit-budgeted worker-thread relay shared by utility worker hosts and the backend. */
export function createUtilityWorkerRelay(options?: {
  budgetBytes?: number
  maxOldGenerationSizeMb?: number
  onWorkersChanged?: () => void
}) {
  const workers = new Map<number, Worker>()
  const ports = new Map<number, UtilityWorkerRelayPort>()
  let isStopping = false
  let stopping: Promise<void> | undefined
  const send = (port: UtilityWorkerRelayPort, event: UtilityWorkerPortEvent): void =>
    port.postMessage(event)
  const relay = (id: number, bytes: Uint8Array, seq?: number): void => {
    const port = ports.get(id)
    if (!port) {
      return
    }
    for (let start = 0; start < bytes.byteLength; start += UTILITY_WORKER_MESSAGE_CHUNK_BYTES) {
      const end = Math.min(start + UTILITY_WORKER_MESSAGE_CHUNK_BYTES, bytes.byteLength)
      const view = bytes.subarray(start, end)
      const chunk =
        view.byteOffset === 0 && view.byteLength === view.buffer.byteLength
          ? view
          : new Uint8Array(view)
      send(port, {
        type: 'message',
        bytes: chunk,
        more: end < bytes.byteLength,
        ...(seq === undefined ? {} : { seq })
      })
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
  if (options?.budgetBytes !== undefined) {
    budget.setLimit(options.budgetBytes)
  }

  return {
    workers,
    setBudget: (bytes: number): void => budget.setLimit(bytes),
    ack: (seq: number): void => budget.ack(seq),
    ackBatch: (seqs: readonly number[]): void => budget.ackBatch(seqs),
    host(request: UtilityWorkerSpawnRequest, port: UtilityWorkerRelayPort): void {
      if (isStopping) {
        send(port, {
          type: 'error',
          error: { name: 'Error', message: 'Worker relay is stopping.' }
        })
        send(port, { type: 'exit', code: 1 })
        return
      }
      let worker: Worker
      try {
        if (request.largeSendLog) {
          setWorkerLargeSendLog(request.largeSendLog)
        }
        worker = spawnWorkerThread(hostedEntrySource(request.filename), {
          eval: true,
          name: request.name,
          workerData: request.workerData,
          execArgv: [],
          ...(options?.maxOldGenerationSizeMb !== undefined
            ? { resourceLimits: { maxOldGenerationSizeMb: options.maxOldGenerationSizeMb } }
            : {})
        })
      } catch (error) {
        send(port, { type: 'error', error: failure(error) })
        send(port, { type: 'exit', code: 1 })
        return
      }
      const { id } = request
      ports.set(id, port)
      workers.set(id, worker)
      options?.onWorkersChanged?.()
      worker.on('message', (bytes: Uint8Array | typeof LOADED) =>
        bytes === LOADED
          ? budget.after(id, () => send(port, { type: 'loaded' }))
          : budget.offer(id, bytes)
      )
      worker.on('error', (error) =>
        budget.after(id, () => send(port, { type: 'error', error: failure(error) }))
      )
      worker.once('exit', (code) => {
        workers.delete(id)
        options?.onWorkersChanged?.()
        budget.after(id, () => {
          budget.forget(id)
          ports.delete(id)
          send(port, { type: 'exit', code })
        })
      })
      port.on('message', ({ data }) =>
        data.type === 'post' ? worker.postMessage(data.message) : void worker.terminate()
      )
      port.on('close', () => {
        if (ports.delete(id)) {
          budget.release(id)
        }
        if (!isStopping) {
          void worker.terminate()
        }
      })
      port.start()
    },
    stopAll(timeoutMs = 2_000): Promise<void> {
      isStopping = true
      stopping ??= (async () => {
        const live = Array.from(workers.values())
        workers.clear()
        if (live.length > 0) {
          options?.onWorkersChanged?.()
        }
        for (const [id, port] of Array.from(ports.entries())) {
          ports.delete(id)
          budget.release(id)
          port.close()
        }
        if (live.length === 0) {
          return
        }
        let timer: ReturnType<typeof setTimeout> | undefined
        await Promise.race([
          Promise.allSettled(live.map((worker) => worker.terminate())),
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, timeoutMs)
            timer.unref?.()
          })
        ])
        clearTimeout(timer)
      })()
      return stopping
    }
  }
}

export type UtilityWorkerRelay = ReturnType<typeof createUtilityWorkerRelay>
