import { EventEmitter } from 'node:events'
import { PassThrough, Writable } from 'node:stream'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { windowsSystem32Binary } from '@orca/process-host/windows-system-binary'
import { admitSelfInitiatedTreeKill } from '../pty/process-retirement/own-chromium-tree-kill-guard'
import { WINDOWS_PROCESS_TREE_KILL_TIMEOUT_MS } from '../pty/process-retirement/windows-process-tree-kill'
import {
  canSpawnOnWorkerThread,
  isAbandonedWorkerChildError,
  spawnProcessOnWorkerThread,
  type WorkerThreadChildProcess
} from './worker-thread-child-process'
import type { WorkerThreadChildSpec } from './worker-thread-child-process-protocol'

type PipedWorkerChildDeps = {
  canSpawn?: () => boolean
  spawnTaskkill?: (spec: WorkerThreadChildSpec) => WorkerThreadChildProcess
  admitTreeKill?: (pid: number, site: string) => boolean
}

type PipedWorkerChildProcess = ChildProcessWithoutNullStreams & {
  readonly ready: Promise<void>
  readonly numericIdentityRetired: boolean
  readonly terminateWindowsTree: (site: string) => Promise<boolean>
}

/** Adapts a worker-thread child stand-in to the full piped ChildProcess surface used by ACP probes. */
export function wrapWorkerThreadChildAsPipedChildProcess(
  workerChild: WorkerThreadChildProcess,
  deps?: PipedWorkerChildDeps
): PipedWorkerChildProcess {
  const stdout = new PassThrough()
  const stderr = new PassThrough()
  const stdin = new Writable({
    write(chunk, _encoding, callback) {
      if (workerChild.closed) {
        callback(new Error('Worker child process is closed'))
        return
      }
      const data =
        Buffer.isBuffer(chunk) || chunk instanceof Uint8Array ? chunk : Buffer.from(String(chunk))
      workerChild.stdin.write(data)
      callback()
    },
    final(callback) {
      if (!workerChild.closed) {
        workerChild.stdin.end()
      }
      callback()
    }
  })

  workerChild.stdin.on('error', (error: Error) => {
    if (!stdin.destroyed) {
      stdin.destroy(error)
    }
  })
  workerChild.stdout.on('data', (chunk: Buffer) => {
    if (!stdout.destroyed && !stdout.writableEnded) {
      stdout.write(chunk)
    }
  })
  workerChild.stderr.on('data', (chunk: Buffer) => {
    if (!stderr.destroyed && !stderr.writableEnded) {
      stderr.write(chunk)
    }
  })

  let killed = false
  let abandoned = false
  let readySettled = false
  const { promise: ready, resolve: resolveReady } = Promise.withResolvers<void>()
  const settleReady = (): void => {
    if (!readySettled) {
      readySettled = true
      resolveReady()
    }
  }
  const endStreams = (): void => {
    if (!stdout.writableEnded) {
      stdout.end()
    }
    if (!stderr.writableEnded) {
      stderr.end()
    }
    if (!stdin.destroyed && !stdin.writableEnded) {
      stdin.destroy()
    }
  }

  const canSpawn = deps?.canSpawn ?? canSpawnOnWorkerThread
  const spawnTaskkill = deps?.spawnTaskkill ?? spawnProcessOnWorkerThread
  const admitTreeKill =
    deps?.admitTreeKill ??
    ((pid: number, site: string) =>
      admitSelfInitiatedTreeKill({ pid, site, scope: 'win-taskkill-tree' }))

  const terminateWindowsTree = (site: string): Promise<boolean> => {
    const pid = workerChild.pid
    if (
      abandoned ||
      workerChild.closed ||
      workerChild.exitCode !== null ||
      workerChild.signalCode !== null ||
      !pid ||
      !Number.isInteger(pid) ||
      pid <= 0 ||
      !canSpawn() ||
      !admitTreeKill(pid, site)
    ) {
      return Promise.resolve(false)
    }
    let taskkill: WorkerThreadChildProcess
    try {
      taskkill = spawnTaskkill({
        program: windowsSystem32Binary('taskkill.exe'),
        args: ['/pid', String(pid), '/T', '/F'],
        treeRoot: { id: workerChild.id, pid, creationTimeMs: workerChild.creationTimeMs }
      })
      taskkill.stdin.end()
      taskkill.discardOutput()
    } catch {
      return Promise.resolve(false)
    }
    return new Promise<boolean>((resolve) => {
      let settled = false
      const finish = (ended: boolean): void => {
        if (settled) {
          return
        }
        settled = true
        clearTimeout(timer)
        workerChild.off('exit', onRootExit)
        taskkill.removeAllListeners()
        resolve(ended)
      }
      const onRootExit = (): void => taskkill.cancelPendingSpawn()
      const timer = setTimeout(() => {
        taskkill.kill('SIGKILL')
        finish(false)
      }, WINDOWS_PROCESS_TREE_KILL_TIMEOUT_MS)
      timer.unref?.()
      workerChild.once('exit', onRootExit)
      taskkill.once('error', () => finish(false))
      taskkill.once('close', (code, signal) => finish(code === 0 && signal === null))
    })
  }

  const adapter = new EventEmitter()
  Object.defineProperties(adapter, {
    stdin: { value: stdin, writable: true, configurable: true, enumerable: true },
    stdout: { value: stdout, writable: true, configurable: true, enumerable: true },
    stderr: { value: stderr, writable: true, configurable: true, enumerable: true },
    stdio: { value: [stdin, stdout, stderr], enumerable: true },
    connected: { value: false, enumerable: true },
    ready: { value: ready, enumerable: true },
    pid: { get: () => workerChild.pid, enumerable: true },
    exitCode: { get: () => workerChild.exitCode, enumerable: true },
    signalCode: { get: () => workerChild.signalCode, enumerable: true },
    numericIdentityRetired: { get: () => abandoned, enumerable: true },
    terminateWindowsTree: { value: terminateWindowsTree, enumerable: true },
    killed: { get: () => killed, enumerable: true },
    kill: {
      value(signal?: NodeJS.Signals): boolean {
        const delivered = workerChild.kill(signal)
        if (delivered) {
          killed = true
        }
        return delivered
      }
    }
  })

  workerChild.on('spawn', () => {
    settleReady()
    adapter.emit('spawn')
  })
  workerChild.on('error', (error: Error) => {
    settleReady()
    if (isAbandonedWorkerChildError(error)) {
      abandoned = true
      endStreams()
    }
    if (adapter.listenerCount('error') > 0) {
      adapter.emit('error', error)
    }
  })
  workerChild.on('exit', (code: number | null, signal: NodeJS.Signals | null) => {
    adapter.emit('exit', code, signal)
  })
  workerChild.on('close', (code: number | null, signal: NodeJS.Signals | null) => {
    settleReady()
    endStreams()
    adapter.emit('close', code, signal)
  })

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: adapter exposes the ChildProcessWithoutNullStreams pipes, getters, kill(), and lifecycle events used by provider processes.
  return adapter as unknown as PipedWorkerChildProcess
}
