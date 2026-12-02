import { spawnProcess } from '@orca/process-host'
import { expect, it, vi } from 'vitest'
import * as workerProcesses from '../../worker-thread-child-process/worker-thread-child-process'
import { createWorkerThreadChildProcessTestEntry } from '../../worker-thread-child-process/worker-thread-child-process-worker.test-fixtures'
import * as forkedEntry from '../../worker-threads/forked-child-entry-path'
import * as workerEntry from '../../worker-threads/worker-thread-entry-path'
import * as workerSpawner from '../../worker-threads/worker-thread-spawn'
import { gitExecFileAsync } from './git-exec-file'

const lateOutput = `
  const tail = require('node:child_process').spawn(
    process.execPath,
    ['-e', 'setTimeout(() => process.stdout.write("late Git output"), 750)'],
    { stdio: ['ignore', 1, 'ignore'], detached: true, windowsHide: true }
  );
  tail.unref();
  process.stdout.write(process.ppid + '\\n');
`

it.skipIf(process.platform !== 'win32')(
  'captures complete Git output from a separate process while the app launches agents',
  async () => {
    const entry = await createWorkerThreadChildProcessTestEntry()
    const workers: ReturnType<typeof workerSpawner.spawnWorkerThread>[] = []
    const agents: { child: ReturnType<typeof spawnProcess>; closed: Promise<void> }[] = []
    const spawnWorker = workerSpawner.spawnWorkerThread
    const launch = workerProcesses.spawnProcessOnWorkerThread
    const threadPath = vi
      .spyOn(workerEntry, 'resolveWorkerThreadEntryPath')
      .mockReturnValue(entry.entryPath)
    const forkPath = vi
      .spyOn(forkedEntry, 'getForkedChildEntryPath')
      .mockReturnValue(entry.entryPath)
    const worker = vi
      .spyOn(workerSpawner, 'spawnWorkerThread')
      .mockImplementation((path, options) => {
        const created = spawnWorker(path, options)
        workers.push(created)
        return created
      })
    const spawn = vi
      .spyOn(workerProcesses, 'spawnProcessOnWorkerThread')
      .mockImplementation((spec, route) =>
        launch(
          spec.args[0] === 'status'
            ? { ...spec, program: process.execPath, args: ['-e', lateOutput] }
            : spec,
          route
        )
      )
    const options = {
      cwd: process.cwd(),
      admissionTier: 'status' as const,
      timeoutMsForTest: 8_000
    }
    const abort = new AbortController()
    let status: Promise<unknown> | undefined
    try {
      expect(workers).toHaveLength(0)
      const start = performance.now()
      await expect(gitExecFileAsync(['--version'], options)).resolves.toMatchObject({
        stdout: expect.stringMatching(/^git version /)
      })
      const coldMs = performance.now() - start
      const warmStart = performance.now()
      await gitExecFileAsync(['--version'], options)
      if (process.env.ORCA_MEASURE_WINDOWS_GIT_STARTUP === '1') {
        console.info(
          `Windows Git --version cold=${coldMs.toFixed(1)}ms warm=${(performance.now() - warmStart).toFixed(1)}ms`
        )
      }

      const queued = Promise.all(
        Array.from({ length: 3 }, () =>
          gitExecFileAsync(['status', '--porcelain'], { ...options, signal: abort.signal })
        )
      )
      status = queued
      void queued.catch(() => {})
      await new Promise<void>((resolve) => setImmediate(resolve))
      for (let i = 0; i < 6; i++) {
        const child = spawnProcess({
          program: process.execPath,
          args: ['-e', 'process.stdin.resume()'],
          stdio: ['pipe', 'ignore', 'ignore']
        })
        child.on('error', () => {})
        agents.push({
          child,
          closed: new Promise((resolve) => child.once('close', () => resolve()))
        })
      }

      const results = await queued
      const [first] = results
      const ownerPid = Number(first.stdout.split('\n')[0])
      expect(ownerPid).toBeGreaterThan(0)
      expect(ownerPid).not.toBe(process.pid)
      expect(results).toEqual(
        Array.from({ length: 3 }, () => ({ stdout: `${ownerPid}\nlate Git output`, stderr: '' }))
      )
      expect(
        agents.every(
          ({ child }) => child.pid && child.exitCode === null && child.signalCode === null
        )
      ).toBe(true)
    } finally {
      abort.abort()
      for (const { child } of agents) {
        child.stdin?.end()
      }
      await Promise.allSettled([status, ...agents.map(({ closed }) => closed)])
      spawn.mockRestore()
      worker.mockRestore()
      forkPath.mockRestore()
      threadPath.mockRestore()
      await Promise.all(workers.map((child) => child.terminate()))
      await entry.dispose()
    }
  }
)
