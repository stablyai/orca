import { ChildProcess } from 'node:child_process'
import {
  setDefaultWindowsTaskkillLauncher,
  startWindowsTreeKill
} from '@orca/process-host/windows-tree-kill'
import { installMainProcessLaunchers } from '../startup/main-process-launchers'
import * as table from '../windows/windows-process-table'
import * as guard from '../pty/process-retirement/own-chromium-tree-kill-guard'
import * as workerHost from './worker-thread-child-process'
import { setWindowsDiscovery } from './windows-discovery'
import { launchProcessSpecOnWindowsWorker } from '../git/command-runner/process-capture/process-spec-worker-launch'
import { Worker } from 'node:worker_threads'
import { afterEach, expect, it, vi } from 'vitest'
import {
  spawnNativeProcess,
  spawnNativeProcessSync,
  execNativeFileSync
} from '@orca/process-host/native-process-spawn'
import { setSyncSpawnBoundary } from '@orca/process-host/spawn-observer'
import {
  describeSyncCall,
  recordSyncCallsOnThisThread,
  resetSyncCallsForTests,
  longestSyncCall,
  enterSyncCall,
  exitSyncCall
} from '../diagnostics/main-sync-calls'
import { createWorkerThreadChildProcessTestEntry } from './worker-thread-child-process-worker.test-fixtures'
import { WorkerThreadChildProcessHost } from './worker-thread-child-process'

afterEach(() => {
  setSyncSpawnBoundary()
  resetSyncCallsForTests()
})

it('loads the bundled child worker and answers a configured shell request', async () => {
  vi.stubEnv('ORCA_CHILD_PROCESS_WORKER_DISABLED', '0')
  const entry = await createWorkerThreadChildProcessTestEntry()
  const worker = new Worker(entry.entryPath)
  try {
    const host = new WorkerThreadChildProcessHost(() => worker)
    expect(await host.discover({ kind: 'shell', shell: 'cmd.exe' })).toEqual({
      kind: 'shell',
      shell: 'cmd.exe',
      gitBashPath: null,
      fallback: null
    })
  } finally {
    await worker.terminate()
    await entry.dispose()
  }
})

it.each([
  ['spawn', spawnNativeProcess],
  ['spawnSync', spawnNativeProcessSync],
  ['execFileSync', execNativeFileSync]
] as const)('records only the basename when %s throws', (method, launch) => {
  recordSyncCallsOnThisThread(true)
  setSyncSpawnBoundary({ enter: enterSyncCall, exit: exitSyncCall })
  expect(() => launch('C:\\private\\tools\\probe.exe', ['private\0argument'], {})).toThrow()
  const call = longestSyncCall()
  expect(call && describeSyncCall(call.source, call.label, 100)).toBe(
    `child_process.${method}: probe.exe`
  )
})

const platform = process.platform
afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform })
  setDefaultWindowsTaskkillLauncher(null)
  setWindowsDiscovery()
  vi.restoreAllMocks()
  vi.useRealTimers()
  vi.unstubAllEnvs()
})
function setup() {
  vi.useFakeTimers()
  Object.defineProperty(process, 'platform', { value: 'win32' })
  vi.stubEnv('ORCA_CHILD_PROCESS_WORKER_DISABLED', '0')
  vi.spyOn(table, 'readWindowsProcessCreationTime').mockReturnValue(111)
  vi.spyOn(guard, 'admitSelfInitiatedTreeKill').mockReturnValue(true)
  vi.spyOn(process, 'kill').mockReturnValue(true)
  vi.spyOn(workerHost, 'canSpawnOnWorkerThread').mockReturnValue(true)
  const children: workerHost.WorkerThreadChildProcess[] = []
  const spawn = vi.spyOn(workerHost, 'spawnProcessOnWorkerThread').mockImplementation(() => {
    const child = new workerHost.WorkerThreadChildProcess(children.length, () => false)
    children.push(child)
    return child
  })
  installMainProcessLaunchers()
  return { children, spawn }
}
it('waits for worker taskkill proof and bounds a lost close', async () => {
  const { children, spawn } = setup()
  const tree = startWindowsTreeKill(new ChildProcess(), 123, () => {})
  const spec = spawn.mock.calls[0][0]
  expect(spec.program).toMatch(/System32\\taskkill.exe$/i)
  expect(spec.args).toEqual(['/pid', '123', '/t', '/f'])
  expect(tree.verdict()).toBe('live')
  children[0].emit('close', 0, null)
  expect(await tree.settled).toBe('exited')
  const exited = new ChildProcess()
  const cancelled = startWindowsTreeKill(exited, 789, () => {})
  const cancel = vi.spyOn(children[1], 'cancelPendingSpawn')
  exited.emit('exit', 0, null)
  expect(cancel).toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(2000)
  expect(await cancelled.settled).toBe('unverifiable')
  const lost = startWindowsTreeKill(new ChildProcess(), 456, () => {})
  await vi.advanceTimersByTimeAsync(30_000)
  expect(await lost.settled).toBe('unverifiable')
})

it.each(['queued', 'started', 'exited', 'reused'])(
  'binds cleanup after worker loss with a %s walk or root',
  async (state) => {
    const { children, spawn } = setup()
    const verified = vi.fn()
    const launched = launchProcessSpecOnWindowsWorker(
      {
        program: 'tool.exe',
        args: [],
        terminationBarrier: true,
        onTreeTerminationVerified: verified
      },
      undefined,
      () => {},
      true
    )
    if (!launched) {
      throw new Error('missing worker launch')
    }
    const [root] = children
    root.receive({ type: 'spawn', id: 0, pid: 900, creationTimeMs: 111 })
    const tree = startWindowsTreeKill(launched.child, 900, () => {})
    expect(spawn.mock.calls[1][0].treeRoot).toEqual({ id: 0, pid: 900, creationTimeMs: 111 })
    if (state === 'started') {
      children[1].receive({ type: 'spawn', id: 1, pid: 901 })
    }
    if (state === 'exited') {
      root.receive({ type: 'exit', id: 0, code: 0, signal: null })
    }
    if (state === 'reused') {
      vi.mocked(table.readWindowsProcessCreationTime).mockReturnValue(222)
    }
    const error = { message: 'lost', code: workerHost.WORKER_CHILD_ABANDONED_CODE }
    root.receive({ type: 'error', id: 0, error })
    children[1].receive({ type: state === 'started' ? 'error' : 'spawn-error', id: 1, error })
    if (state === 'queued') {
      expect(spawn.mock.calls[2][0].treeRoot).toEqual({ pid: 900, creationTimeMs: 111 })
      expect(tree.verdict()).toBe('live')
      children[2].emit('close', 0, null)
    }
    expect(await tree.settled).toBe(state === 'queued' ? 'exited' : 'unverifiable')
    await Promise.resolve()
    expect(verified).toHaveBeenCalledTimes(state === 'queued' ? 1 : 0)
    expect(children.length).toBe(state === 'queued' ? 3 : 2)
    expect(vi.mocked(process.kill).mock.calls.filter(([, signal]) => signal !== 0)).toEqual(
      state === 'started' ? [[900]] : []
    )
  }
)
