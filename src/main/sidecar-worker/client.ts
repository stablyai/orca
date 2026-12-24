import { spawnProcess } from '@orca/process-host'
import { dirname, isAbsolute } from 'node:path'
import { isMainThread } from 'node:worker_threads'
import { startRustSidecarProbe } from '../ipc/filesystem/watcher-process/child-lifecycle/rust-sidecar-discovery'
import {
  recordSidecarWorker,
  type SidecarWorkerOperation,
  type SidecarWorkerOutcome
} from './telemetry'

const MAX_PENDING = 16
const MAX_REPLY = 256 * 1024
const decoder = new TextDecoder('utf-8', { fatal: true })

type Call = {
  op: SidecarWorkerOperation
  line: string
  finish: (outcome: SidecarWorkerOutcome, result?: unknown) => void
}

let nextId = 0
let current: Connection | undefined
let pending = 0
const failed = new Set<SidecarWorkerOperation>()

class Connection {
  private readonly child
  private readonly calls = new Map<number, Call>()
  private operations?: Set<string>
  private idle?: NodeJS.Timeout
  private readonly buffer = Buffer.allocUnsafe(MAX_REPLY)
  private used = 0
  private idleMs = 10_000

  constructor(binary: string) {
    const child = spawnProcess({
      program: binary,
      args: ['worker'],
      cwd: dirname(binary),
      detached: false,
      stdio: 'pipe'
    })
    child.on('error', () => this.stop('failure'))
    if (!child.stdin || !child.stdout || !child.stderr) {
      // Node can report fd exhaustion asynchronously without creating pipes.
      if (child.pid) {
        child.kill('SIGKILL')
      }
      throw new Error('Worker pipes unavailable')
    }
    this.child = child
    child.unref()
    child.stderr.resume()
    for (const stream of [child.stdin, child.stdout, child.stderr]) {
      if ('unref' in stream && typeof stream.unref === 'function') {
        stream.unref()
      }
      stream.on('error', () => this.stop('failure'))
    }
    child.once('exit', this.shutdown)
    child.stdout.once('end', this.shutdown)
    child.stdout.on('data', (chunk: Buffer) => this.receive(chunk))
    process.once('exit', this.shutdown)
  }

  private readonly shutdown = (): void => {
    this.stop('failure')
  }

  stop(reason: SidecarWorkerOutcome, culprit?: SidecarWorkerOperation): void {
    if (current !== this) {
      return
    }
    current = undefined
    process.off('exit', this.shutdown)
    clearTimeout(this.idle)
    for (const call of this.calls.values()) {
      if (!culprit || call.op === culprit) {
        failed.add(call.op)
      }
      call.finish(culprit && call.op !== culprit ? 'failure' : reason)
    }
    this.calls.clear()
    this.child.stdin.destroy()
    this.child.stdout.destroy()
    this.child.stderr.destroy()
    try {
      this.child.kill('SIGKILL')
    } catch {
      // Closing stdin also ends the worker if the process handle is already gone.
    }
  }

  send(id: number, call: Call): void {
    clearTimeout(this.idle)
    this.calls.set(id, call)
    if (!this.operations) {
      return
    }
    if (!this.operations.has(call.op)) {
      failed.add(call.op)
      this.complete(id, 'unsupported')
      return
    }
    try {
      this.child.stdin.write(call.line)
    } catch {
      this.stop('failure')
    }
  }

  private complete(id: number, outcome: SidecarWorkerOutcome, result?: unknown): void {
    const call = this.calls.get(id)
    if (!call) {
      this.stop('invalid')
      return
    }
    this.calls.delete(id)
    if (outcome === 'ready' && call.op === 'socket-holders') {
      // Outlast the 120s unfocused Ports poll so each scan avoids a fresh spawn.
      this.idleMs = 150_000
    }
    call.finish(outcome, result)
    if (!this.calls.size) {
      this.idle = setTimeout(this.shutdown, this.idleMs)
      this.idle.unref()
    }
  }

  private receive(chunk: Buffer): void {
    try {
      let start = 0
      while (start < chunk.length && current === this) {
        const nl = chunk.indexOf(10, start)
        const end = nl === -1 ? chunk.length : nl
        if (this.used + end - start > MAX_REPLY) {
          this.stop('invalid')
          return
        }
        this.used += chunk.copy(this.buffer, this.used, start, end)
        if (nl === -1) {
          return
        }
        const frame: unknown = JSON.parse(decoder.decode(this.buffer.subarray(0, this.used)))
        this.used = 0
        this.accept(frame)
        start = nl + 1
      }
    } catch {
      this.stop('invalid')
    }
  }

  private accept(frame: unknown): void {
    if (!frame || typeof frame !== 'object') {
      this.stop('invalid')
      return
    }
    if (!this.operations) {
      if (
        !('version' in frame) ||
        frame.version !== 1 ||
        !('operations' in frame) ||
        !Array.isArray(frame.operations) ||
        !frame.operations.every((v: unknown) => typeof v === 'string')
      ) {
        this.stop('unsupported')
        return
      }
      this.operations = new Set(frame.operations)
      for (const [id, call] of this.calls) {
        this.send(id, call)
      }
      return
    }
    if (!('id' in frame) || typeof frame.id !== 'number') {
      this.stop('invalid')
    } else if ('unsupported' in frame && frame.unsupported === true) {
      this.complete(frame.id, 'unsupported')
    } else if ('result' in frame) {
      this.complete(frame.id, 'ready', frame.result)
    } else {
      this.stop('invalid')
    }
  }
}

/** Read-only operations only. An undefined result selects the existing backend. */
export async function requestSidecarWorker<T>(
  op: SidecarWorkerOperation,
  input: unknown,
  timeoutMs: number,
  validate: (value: unknown) => value is T,
  signal?: AbortSignal
): Promise<T | undefined> {
  const enabled = process.env.ORCA_RUST_WORKERS
  if (
    !isMainThread ||
    (enabled && enabled !== '1' && !enabled.split(',').includes(op)) ||
    process.platform === 'darwin'
  ) {
    recordSidecarWorker(op, 'disabled')
    return
  }
  if (signal?.aborted || failed.has(op) || timeoutMs <= 0) {
    return
  }
  if (pending >= MAX_PENDING) {
    recordSidecarWorker(op, 'capacity')
    return
  }
  const id = ++nextId
  const line = `${JSON.stringify({ id, op, input })}\n`
  // JSON.stringify escapes lone UTF-16 surrogates, which serde_json cannot decode.
  if (/(?<!\\)(?:\\\\)*\\ud[89a-f]/u.test(line)) {
    recordSidecarWorker(op, 'unsupported')
    return
  }
  if (Buffer.byteLength(line) > 64 * 1024) {
    recordSidecarWorker(op, 'capacity')
    return
  }
  pending++
  return new Promise((resolve) => {
    let connection: Connection | undefined
    let done = false
    const finish: Call['finish'] = (outcome, result) => {
      if (done) {
        return
      }
      done = true
      pending--
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      if (outcome === 'ready') {
        try {
          if (validate(result)) {
            recordSidecarWorker(op, 'ready')
            resolve(result)
            return
          }
        } catch {
          // A decoder exception is also a malformed reply.
        }
        failed.add(op)
        outcome = 'invalid'
      }
      if (!signal?.aborted && (outcome !== 'unavailable' || !failed.has(op))) {
        recordSidecarWorker(op, outcome)
      }
      resolve(undefined)
    }
    // Keep a cancelled read charged until its physical reply or timeout.
    const abort = () => resolve(undefined)
    signal?.addEventListener('abort', abort, { once: true })
    const timer = setTimeout(() => {
      if (connection) {
        connection.stop('timeout', op)
      } else {
        failed.add(op)
        finish('timeout')
      }
    }, timeoutMs)
    const override = process.env.ORCA_SIDECAR_BIN
    const probe = override ? Promise.resolve(override) : startRustSidecarProbe()
    void probe
      .then((binary) => {
        if (done || signal?.aborted || failed.has(op) || !binary || !isAbsolute(binary)) {
          finish('unavailable')
          return
        }
        current ??= new Connection(binary)
        connection = current
        connection.send(id, { op, line, finish })
      })
      .catch(() => {
        failed.add(op)
        finish('failure')
      })
  })
}
