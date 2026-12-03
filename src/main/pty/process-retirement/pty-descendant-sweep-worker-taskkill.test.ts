import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
import * as workerProcesses from '../../worker-thread-child-process/worker-thread-child-process'
import { installRealWorkerThreadChildProcesses } from '../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { isWindowsProcessStartTimeAvailable } from '../../windows/windows-process-table'
import { killWithDescendantSweep } from './pty-descendant-termination'

installRealWorkerThreadChildProcesses()

const roots: ReturnType<typeof spawn>[] = []
afterEach(() => {
  for (const root of roots.splice(0)) {
    root.kill()
  }
})

// Real launches through a built process worker; process creation can take seconds on Windows.
it.runIf(process.platform === 'win32' && isWindowsProcessStartTimeAvailable())(
  "ends a PTY root through a taskkill the process worker starts, bound to the root's identity",
  async () => {
    vi.spyOn(workerProcesses, 'canSpawnOnWorkerThread').mockReturnValue(true)
    const root = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
    roots.push(root)
    await once(root, 'spawn')
    const exited = once(root, 'exit')

    await killWithDescendantSweep(root.pid!, () => {}, {
      platform: 'win32',
      verifyTreeKillTarget: () => Promise.resolve('own')
    })
    await exited

    const launches = vi.mocked(workerProcesses.spawnProcessOnWorkerThread).mock
    const index = launches.calls.findIndex(([spec]) => spec.args.includes('/t'))
    expect(launches.calls[index]?.[0].withdrawUnlessIdentity).toEqual([
      { pid: root.pid, creationTimeMs: expect.any(Number) }
    ])
    // A pid proves the worker created taskkill, not a withdrawal or a rerun from main.
    expect(launches.results[index]?.value.pid).toBeGreaterThan(0)
  },
  30_000
)
