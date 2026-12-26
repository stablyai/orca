import { EventEmitter } from 'node:events'
import { MessageChannel } from 'node:worker_threads'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { runProcess, setDefaultProcessLauncher } from '@orca/process-host'
import type * as WorkerChildModule from '../../../worker-thread-child-process/worker-thread-child-process'
import { WorkerThreadChildProcessHost } from '../../../worker-thread-child-process/worker-thread-child-process'
import type { WorkerThreadChildRequest } from '../../../worker-thread-child-process/worker-thread-child-process-protocol'
import { serveWorkerThreadChildProcesses } from '../../../worker-thread-child-process/worker-thread-child-process-server'
import type { WorkerRequestTransport } from '../../../worker-threads/worker-thread-transport'
import {
  launchPlainProcessSpecOnPosixWorker,
  launchProcessSpecOnWindowsWorker
} from './process-spec-worker-launch'

const workerMock: {
  readyNow: boolean
  whenReady: (() => Promise<boolean>) | null
  host: WorkerThreadChildProcessHost | null
  lastChild: { exitCode: number | null } | null
} = vi.hoisted(() => ({
  readyNow: false,
  whenReady: null,
  host: null,
  lastChild: null
}))

vi.mock(
  '../../../worker-thread-child-process/worker-thread-child-process',
  async (importOriginal) => {
    const actual = await importOriginal<typeof WorkerChildModule>()
    return {
      ...actual,
      canSpawnOnWorkerThread: () => workerMock.host?.available() ?? false,
      spawnWorkerReadyNow: () => workerMock.readyNow,
      whenSpawnWorkerReady: () =>
        workerMock.whenReady
          ? workerMock.whenReady()
          : (workerMock.host?.whenReady() ?? Promise.resolve(workerMock.readyNow)),
      spawnProcessOnWorkerThread: (
        spec: Parameters<typeof actual.spawnProcessOnWorkerThread>[0]
      ) => {
        if (!workerMock.host) {
          throw new Error('Test worker host not initialized')
        }
        workerMock.lastChild = workerMock.host.spawn(spec)
        return workerMock.lastChild
      }
    }
  }
)

it.skipIf(process.platform !== 'win32')(
  'keeps a WSL Git writer fenced when the worker is lost and only the Windows root exited',
  async () => {
    const transport = Object.assign(new EventEmitter(), {
      postMessage: (request: WorkerThreadChildRequest) => {
        if (request.type === 'spawn') {
          queueMicrotask(() => {
            const { id } = request
            transport.emit('message', { type: 'spawn', id, pid: 0x7fffffff })
            transport.emit('message', { type: 'exit', id, code: 0, signal: null })
            transport.emit('exit', 1)
          })
        }
      },
      terminate: async () => 0,
      unref: () => {}
    })
    const host = new WorkerThreadChildProcessHost(() => transport)
    workerMock.host = host
    try {
      const ready = host.whenReady()
      transport.emit('message', { type: 'ready' })
      expect(await ready).toBe(true)
      const lifecycle: string[] = []
      const reportTerminated = () => lifecycle.push('terminated')
      const result = runProcess({
        program: process.execPath,
        terminationBarrier: { signal: async () => false, force: async () => false },
        onChildTerminated: reportTerminated,
        launch: (spec) =>
          launchProcessSpecOnWindowsWorker(spec, () => lifecycle.push('lost'), reportTerminated)
      })
      await expect(result).rejects.toMatchObject({ code: 'ERR_ORCA_WORKER_CHILD_ABANDONED' })
      await new Promise<void>((resolve) => setImmediate(resolve))
      expect(lifecycle).toEqual(['lost'])
    } finally {
      workerMock.host = null
    }
  }
)

function createInProcessWorkerHost(): {
  host: WorkerThreadChildProcessHost
  close: () => void
  loseWorker: () => void
} {
  const { port1, port2 } = new MessageChannel()
  serveWorkerThreadChildProcesses(port2)
  const emitter = new EventEmitter()
  const transport: WorkerRequestTransport = {
    on: (event, listener) => emitter.on(event, listener),
    off: (event, listener) => emitter.off(event, listener),
    removeAllListeners: () => emitter.removeAllListeners(),
    postMessage: (message) => port1.postMessage(message),
    terminate: async () => {
      port1.close()
      port2.close()
      return 0
    },
    unref: () => {
      port1.unref()
      port2.unref()
    }
  }
  port1.on('message', (event) => emitter.emit('message', event))
  const host = new WorkerThreadChildProcessHost(() => transport)
  return {
    host,
    loseWorker: () => emitter.emit('exit', 1),
    close: () => {
      port1.close()
      port2.close()
    }
  }
}

describe.skipIf(process.platform === 'win32')('launchPlainProcessSpecOnPosixWorker', () => {
  let closeHost: (() => void) | null = null

  afterEach(() => {
    setDefaultProcessLauncher(null)
    workerMock.readyNow = false
    workerMock.whenReady = null
    workerMock.host = null
    closeHost?.()
    closeHost = null
  })

  it('runs terminationBarrier: true on the worker and kills its POSIX process group on abort', async () => {
    const setup = createInProcessWorkerHost()
    closeHost = setup.close
    workerMock.host = setup.host
    workerMock.readyNow = true
    expect(await setup.host.whenReady()).toBe(true)

    setDefaultProcessLauncher(launchPlainProcessSpecOnPosixWorker)
    const abort = new AbortController()
    let stderrBuf = ''
    const result = await runProcess({
      program: process.execPath,
      args: [
        '-e',
        'const { spawn } = require("node:child_process"); const g = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60_000)"], { stdio: "ignore" }); process.stderr.write(g.pid + "\\n"); setTimeout(() => {}, 60_000)'
      ],
      terminationBarrier: true,
      signal: abort.signal,
      onStderr: (chunk) => {
        stderrBuf += chunk.toString()
        if (stderrBuf.includes('\n')) {
          abort.abort()
        }
      },
      timeoutMs: 10_000
    })

    const grandchildPid = Number(stderrBuf.trim())
    expect(Number.isInteger(grandchildPid) && grandchildPid > 1).toBe(true)
    expect(result.timedOut).toBe(false)
    // The worker's POSIX process-group stop must have killed the grandchild too.
    expect(() => process.kill(grandchildPid, 0)).toThrow()
  })

  it('kills a running child whose worker was lost, so it cannot outlive its timeout', async () => {
    const setup = createInProcessWorkerHost()
    closeHost = setup.close
    workerMock.host = setup.host
    workerMock.readyNow = true
    expect(await setup.host.whenReady()).toBe(true)

    setDefaultProcessLauncher(launchPlainProcessSpecOnPosixWorker)
    let pid = 0
    const run = runProcess({
      program: process.execPath,
      // Never reads stdin, so closed pipes alone would not end it.
      args: ['-e', 'process.stderr.write(String(process.pid)); setTimeout(() => {}, 60_000)'],
      onStderr: (chunk) => {
        pid = Number(chunk.toString())
        setup.loseWorker()
      },
      timeoutMs: 30_000
    })

    await expect(run).rejects.toMatchObject({ code: 'ERR_ORCA_WORKER_CHILD_ABANDONED' })
    expect(pid).toBeGreaterThan(1)
    await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(), { timeout: 5_000 })
  })

  it('leaves the group of an already-exited barrier root alone when its worker is lost', async () => {
    const setup = createInProcessWorkerHost()
    closeHost = setup.close
    workerMock.host = setup.host
    workerMock.readyNow = true
    expect(await setup.host.whenReady()).toBe(true)

    setDefaultProcessLauncher(launchPlainProcessSpecOnPosixWorker)
    let pids: number[] = []
    const run = runProcess({
      program: process.execPath,
      // The root exits at once; the helper it leaves behind keeps the output pipes open, so no close follows.
      args: [
        '-e',
        'const helper = require("node:child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 60_000)"], { stdio: "inherit" }); process.stderr.write(process.pid + " " + helper.pid); process.exit(0)'
      ],
      terminationBarrier: true,
      onStderr: (chunk) => {
        pids = chunk.toString().split(' ').map(Number)
      },
      timeoutMs: 30_000
    })
    const settled = run.then(
      () => 'resolved',
      (error: NodeJS.ErrnoException) => error.code
    )
    await vi.waitFor(() => expect(pids).toHaveLength(2), { timeout: 5_000 })
    const [rootPid, helperPid] = pids
    const kill = vi.spyOn(process, 'kill')
    try {
      await vi.waitFor(() => expect(workerMock.lastChild?.exitCode).toBe(0), { timeout: 5_000 })
      setup.loseWorker()

      expect(await settled).toBe('ERR_ORCA_WORKER_CHILD_ABANDONED')
      expect(kill).not.toHaveBeenCalledWith(-rootPid, 'SIGKILL')
    } finally {
      kill.mockRestore()
      process.kill(helperPid, 'SIGKILL')
    }
  })
})
