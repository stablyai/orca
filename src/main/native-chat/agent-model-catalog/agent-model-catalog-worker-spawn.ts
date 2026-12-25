import type { ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { PassThrough, Writable } from 'node:stream'
import { spawnProcess } from '@orca/process-host'
import type { ProcessSpec } from '@orca/process-host/process-spec'
import type { ProviderProcessSpawner } from '../../provider-process/provider-process-spawn'
import {
  endAbandonedWorkerChild,
  killSpawnedCommandTree
} from '../../git/command-runner/process-capture/spawned-command-tree-kill'
import {
  canSpawnOnWorkerThread,
  isAbandonedWorkerChildError,
  spawnProcessOnWorkerThread,
  workerDisabled,
  type WorkerThreadChildProcess
} from '../../worker-thread-child-process/worker-thread-child-process'

const endStream = (s: PassThrough): Promise<void> => {
  if (!s.writableEnded) {
    s.end()
  }
  return s.readableEnded || s.destroyed
    ? Promise.resolve()
    : new Promise((r) => {
        s.once('end', r).once('close', r)
        if (s.readableFlowing !== true) {
          s.resume()
        }
      })
}

class ListingWorkerChildProcess extends EventEmitter {
  readonly stdout = new PassThrough()
  readonly stderr = new PassThrough()
  readonly stdin: Writable
  readonly ready: Promise<void>
  killed = false
  outcomeLost = false
  private spawnFailed = false
  private exited = false

  constructor(private readonly worker: WorkerThreadChildProcess) {
    super()
    this.ready = new Promise((r) => {
      const done = (): void => r()
      worker.once('spawn', done).once('error', done).once('close', done)
    })
    this.stdin = new Writable({
      decodeStrings: false,
      write: (chunk: Buffer | string, _enc, cb) => {
        worker.stdin.write(typeof chunk === 'string' ? chunk : new Uint8Array(chunk))
        cb()
      },
      final: (cb) => {
        worker.stdin.end()
        cb()
      }
    })
    for (const name of ['stdout', 'stderr'] as const) {
      worker[name].on('data', (chunk: Buffer) => {
        if (!this[name].destroyed && !this[name].writableEnded) {
          this[name].write(chunk)
        }
      })
      this[name].once('close', () => worker.discardOutput(name))
    }
    worker.stdin.on('error', (err: Error) => {
      if (this.stdin.listenerCount('error') === 0) {
        this.fail(err)
      } else if (!this.stdin.destroyed) {
        this.stdin.destroy(err)
      }
    })
    worker.on('spawn', () => this.emit('spawn'))
    worker.on('error', (err: Error) => this.fail(err))
    worker.on('exit', (code: number | null, sig: NodeJS.Signals | null) => this.emitExit(code, sig))
    worker.on('close', (code: number | null, sig: NodeJS.Signals | null) => {
      void Promise.all([endStream(this.stdout), endStream(this.stderr)]).then(() =>
        this.emit('close', code, sig)
      )
    })
  }

  get pid() {
    return this.worker.pid
  }
  get exitCode() {
    return this.worker.exitCode
  }
  get signalCode() {
    return this.worker.signalCode
  }
  get numericIdentityRetired() {
    return this.outcomeLost
  }

  kill(): boolean {
    if (this.worker.closed) {
      return false
    }
    this.killed = true
    void killSpawnedCommandTree(this.worker)
    return true
  }

  private emitExit(code: number | null, signal: NodeJS.Signals | null): void {
    if (!this.spawnFailed && !this.exited) {
      this.exited = true
      this.emit('exit', code, signal)
    }
  }

  private fail(error: Error): void {
    const abandoned = isAbandonedWorkerChildError(error)
    const hadPid = this.worker.pid !== undefined
    this.spawnFailed ||= !hadPid
    const cleanup = abandoned && hadPid && !this.outcomeLost
    this.outcomeLost ||= cleanup
    if (this.listenerCount('error') > 0) {
      this.emit('error', error)
    }
    if (!abandoned) {
      return
    }
    if (cleanup) {
      endAbandonedWorkerChild(this.worker, undefined, () => this.emitExit(null, null))
    }
    void Promise.all([endStream(this.stdout), endStream(this.stderr)])
  }
}

/** Windows-only spawner for model listings on the shared process worker; undefined elsewhere. */
export function modelCatalogWorkerSpawner(
  platform: NodeJS.Platform = process.platform
): ProviderProcessSpawner | undefined {
  if (platform !== 'win32') {
    return undefined
  }
  return (spec: ProcessSpec) => {
    const unsupported =
      (Array.isArray(spec.stdio) && spec.stdio.length > 3) ||
      spec.detached ||
      spec.windowsVerbatimArguments ||
      spec.serialization
    if (unsupported || workerDisabled() || !canSpawnOnWorkerThread()) {
      return spawnProcess(spec)
    }
    const worker = spawnProcessOnWorkerThread({
      program: spec.program,
      args: [...(spec.args ?? [])],
      ...(spec.cwd ? { cwd: spec.cwd } : {}),
      env: { ...(spec.env ?? process.env) }
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: listing consumers read only these ChildProcess members and three Node streams.
    return new ListingWorkerChildProcess(worker) as unknown as ChildProcess
  }
}
