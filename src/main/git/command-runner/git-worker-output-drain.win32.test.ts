import { createServer, type Socket } from 'node:net'
import { expect, it, vi } from 'vitest'
import { GENERAL_CAP } from '../../../shared/git/admission/git-admission-state'
import * as workerProcesses from '../../worker-thread-child-process/worker-thread-child-process'
import {
  createWorkerThreadChildProcessTestEntry,
  createWorkerThreadChildProcessTestHost
} from '../../worker-thread-child-process/worker-thread-child-process-worker.test-fixtures'
import { acquireGitAdmission } from './admission/git-subprocess-admission'
import { gitExecFileAsync } from './git-exec-file'

// Hand the holder both pipe writers explicitly to reproduce the inherited-handle outcome.
function holdGitOutput(port: number): string {
  const holder = `
    const socket = require('node:net').connect(${port}, '127.0.0.1');
    socket.once('connect', () => process.send('ready'));
    socket.resume();
  `
  return `
    const child = require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(holder)}], {
      stdio: ['ignore', 1, 2, 'ipc'], detached: true, windowsHide: true
    });
    child.once('message', () => {
      child.disconnect();
      child.unref();
      process.stdout.write('status output');
      process.stderr.write('status diagnostic');
    });
  `
}

it.skipIf(process.platform !== 'win32')(
  'returns Git output and admits the next status-tier request while another process holds the pipes',
  async () => {
    const entry = await createWorkerThreadChildProcessTestEntry()
    const host = createWorkerThreadChildProcessTestHost(entry.entryPath)
    host.releaseOutput()
    const spawn = vi.spyOn(workerProcesses, 'spawnProcessOnWorkerThread')
    spawn.mockImplementation((spec) => host.spawn(spec))
    const ready = vi.spyOn(workerProcesses, 'whenSpawnWorkerReady').mockResolvedValue(true)
    const abort = new AbortController()
    const connected = Promise.withResolvers<Socket>()
    const server = createServer((socket) => {
      socket.on('error', () => {})
      connected.resolve(socket)
    })
    const requests: Promise<unknown>[] = []
    const reserved: Awaited<ReturnType<typeof acquireGitAdmission>>[] = []
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        server.listen(0, '127.0.0.1', resolve)
      })
      const address = server.address()
      if (!address || typeof address === 'string') {
        throw new Error('expected a TCP address')
      }
      spawn.mockImplementationOnce((spec) =>
        host.spawn({
          ...spec,
          program: process.execPath,
          args: ['-e', holdGitOutput(address.port)]
        })
      )
      const options = {
        cwd: entry.directory,
        admissionTier: 'status' as const,
        signal: abort.signal,
        timeoutMsForTest: 8_000
      }
      for (let i = 1; i < GENERAL_CAP; i++) {
        reserved.push(await acquireGitAdmission({ ...options, args: ['status'] }))
      }

      const status = gitExecFileAsync(['status', '--porcelain'], options)
      requests.push(status)
      const socket = await Promise.race([
        connected.promise,
        status.then(() => {
          throw new Error('capture completed before the pipe holder connected')
        })
      ])
      const nextStatus = gitExecFileAsync(['--version'], options)
      requests.push(nextStatus)
      const [result, next] = await Promise.all([status, nextStatus])
      expect(result).toEqual({ stdout: 'status output', stderr: 'status diagnostic' })
      expect(next.stdout).toMatch(/^git version /)
      expect(socket.destroyed).toBe(false)
    } finally {
      abort.abort()
      for (const grant of reserved) {
        grant.release()
      }
      await Promise.allSettled(requests)
      void connected.promise.then((socket) => socket.destroy())
      await new Promise<void>((resolve) => server.close(() => resolve()))
      ready.mockRestore()
      spawn.mockRestore()
      await host.dispose()
      await entry.dispose()
    }
  }
)
