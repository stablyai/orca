import { ChildProcess } from 'node:child_process'
import * as treeKill from '@orca/process-host/windows-tree-kill'
import { installMainProcessLaunchers } from '../startup/main-process-launchers'
import * as table from '../windows/windows-process-table'
import * as guard from '../pty/process-retirement/own-chromium-tree-kill-guard'
import * as workerHost from './worker-thread-child-process'
import { setWindowsDiscovery } from './windows-discovery'
import { launchProcessSpecOnWindowsWorker } from '../git/command-runner/process-capture/process-spec-worker-launch'
import { EventEmitter } from 'node:events'
import { Worker } from 'node:worker_threads'
import { afterEach, assert, expect, it, vi } from 'vitest'
import * as nativeSpawn from '@orca/process-host/native-process-spawn'
import { setSyncSpawnBoundary } from '@orca/process-host/spawn-observer'
import * as sync from '../diagnostics/main-sync-calls'
import { createWorkerThreadChildProcessTestEntry } from './worker-thread-child-process-worker.test-fixtures'

it('loads the bundled child worker and answers a configured shell request', async () => {
  vi.stubEnv('ORCA_CHILD_PROCESS_WORKER_DISABLED', '0')
  const entry = await createWorkerThreadChildProcessTestEntry()
  const worker = new Worker(entry.entryPath)
  try {
    const host = new workerHost.WorkerThreadChildProcessHost(() => worker)
    const query = { kind: 'shell', shell: 'cmd.exe' } as const
    expect(await host.discover(query)).toEqual({ ...query, gitBashPath: null, fallback: null })
  } finally {
    await worker.terminate()
    await entry.dispose()
  }
})

it('retries a worker that dies before ready and offers it to local spawners only once it answers', async () => {
  vi.stubEnv('ORCA_CHILD_PROCESS_WORKER_DISABLED', '0')
  vi.useFakeTimers()
  const workers: EventEmitter[] = []
  const host = new workerHost.WorkerThreadChildProcessHost(() => {
    const worker = Object.assign(new EventEmitter(), {
      postMessage: () => {},
      unref: () => {},
      terminate: async () => 0
    })
    workers.push(worker)
    return worker
  })
  const die = () => workers.at(-1)?.emit('exit', 1)
  expect(host.available()).toBe(true)
  die()
  expect(host.available()).toBe(false)
  expect(workers).toHaveLength(2)
  die()
  await vi.advanceTimersByTimeAsync(999)
  await expect(host.discover({ kind: 'registry' })).rejects.toThrow('unavailable')
  expect(workers).toHaveLength(2)
  await vi.advanceTimersByTimeAsync(1)
  const found = host.discover({ kind: 'registry' })
  expect(workers).toHaveLength(3)
  workers[2].emit('message', { type: 'ready' })
  expect(host.available()).toBe(true)
  const result = { kind: 'registry', reads: [] }
  workers[2].emit('message', { type: 'discovered', id: 2, result })
  expect(await found).toEqual(result)
})

it.each([
  ['spawn', nativeSpawn.spawnNativeProcess],
  ['spawnSync', nativeSpawn.spawnNativeProcessSync],
  ['execFileSync', nativeSpawn.execNativeFileSync]
] as const)('records only the basename when %s throws', (method, launch) => {
  sync.recordSyncCallsOnThisThread(true)
  setSyncSpawnBoundary({ enter: sync.enterSyncCall, exit: sync.exitSyncCall })
  expect(() => launch('C:\\private\\tools\\probe.exe', ['private\0argument'], {})).toThrow()
  const call = sync.longestSyncCall()
  expect(call && sync.describeSyncCall(call.source, call.label, 100)).toBe(
    `child_process.${method}: probe.exe`
  )
})

const platform = process.platform
afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform })
  treeKill.setDefaultWindowsTaskkillLauncher(null)
  setWindowsDiscovery()
  setSyncSpawnBoundary()
  sync.resetSyncCallsForTests()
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
  const tree = treeKill.startWindowsTreeKill(new ChildProcess(), 123, () => {})
  const spec = spawn.mock.calls[0][0]
  expect(spec.program).toMatch(/System32\\taskkill.exe$/i)
  expect(spec.args).toEqual(['/pid', '123', '/t', '/f'])
  expect(tree.verdict()).toBe('live')
  children[0].emit('close', 0, null)
  expect(await tree.settled).toBe('exited')
  const exited = new ChildProcess()
  const cancelled = treeKill.startWindowsTreeKill(exited, 789, () => {})
  const cancel = vi.spyOn(children[1], 'cancelPendingSpawn')
  vi.spyOn(exited, 'kill').mockImplementation(() => {
    throw Object.assign(new Error('kill EBADF'), { code: 'EBADF' })
  })
  exited.emit('exit', 0, null)
  expect(cancel).toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(2000)
  expect(await cancelled.settled).toBe('unverifiable')
  expect(exited.kill).toHaveBeenCalledOnce()
  expect(process.kill).not.toHaveBeenCalled()
  const lost = treeKill.startWindowsTreeKill(new ChildProcess(), 456, () => {})
  await vi.advanceTimersByTimeAsync(30_000)
  expect(await lost.settled).toBe('unverifiable')
})

it('leaves native cleanup local when disabled', () => {
  const install = vi.spyOn(treeKill, 'setDefaultWindowsTaskkillLauncher')
  setup()
  vi.stubEnv('ORCA_CHILD_PROCESS_WORKER_DISABLED', '1')
  installMainProcessLaunchers()
  expect(install).toHaveBeenLastCalledWith(null)
})

for (const kind of ['worker', 'native']) {
  const native = kind === 'native'
  const states = ['queued', 'started', 'exited', 'reused', 'unknown']
  it.each(native ? states.concat('deadline') : states)(
    `${kind} root after worker loss (%s)`,
    async (state) => {
      const { children, spawn } = setup()
      const query = vi.spyOn(workerHost, 'queryWindowsDiscovery')
      query.mockResolvedValue({ kind: 'identity', born: 111 })
      const error = { message: 'lost', code: workerHost.WORKER_CHILD_ABANDONED_CODE }
      const onTreeTerminationVerified = vi.fn()
      const spec = { program: 'tool.exe', terminationBarrier: true, onTreeTerminationVerified }
      const kill = vi.fn(() => true)
      const root = native
        ? Object.assign(new ChildProcess(), { pid: 900, kill })
        : launchProcessSpecOnWindowsWorker(spec, undefined, () => {}, true)?.child
      assert.isDefined(root)
      const proxy = native ? undefined : children[0]
      proxy?.receive({ type: 'spawn', id: 0, pid: 900, creationTimeMs: 111 })
      const index = children.length
      const tree = treeKill.startWindowsTreeKill(root, 900, () => {})
      const walk = children[index]
      const bound = { pid: 900, creationTimeMs: 111 }
      if (proxy) {
        expect(spawn.mock.calls[index][0].treeRoot).toEqual({ id: 0, ...bound })
      }
      const started = state === 'started'
      if (started) {
        walk.receive({ type: 'spawn', id: index, pid: 901 })
      }
      vi.mocked(table.readWindowsProcessCreationTime).mockReturnValue(
        state === 'reused' ? 222 : state === 'unknown' ? null : 111
      )
      if (proxy && state === 'exited') {
        proxy.receive({ type: 'exit', id: 0, code: 0, signal: null })
      }
      proxy?.receive({ type: 'error', id: 0, error })
      walk.receive({ type: started ? 'error' : 'spawn-error', id: index, error })
      if (native && state === 'exited') {
        Object.assign(root, { exitCode: 0 })
        root.emit('exit', 0, null)
      }
      walk.emit('close', 0, null)
      vi.advanceTimersByTime(state === 'deadline' ? 30000 : 0)
      const retry = state === 'queued'
      await vi.advanceTimersByTimeAsync(0)
      if (retry) {
        expect(spawn.mock.calls[index + 1][0].treeRoot).toEqual(bound)
        expect(tree.verdict()).toBe('live')
        children[index + 1].emit('close', 0, null)
      }
      expect(await tree.settled).toBe(retry ? 'exited' : 'unverifiable')
      await Promise.resolve()
      expect(onTreeTerminationVerified).toHaveBeenCalledTimes(retry && !native ? 1 : 0)
      expect(kill).toHaveBeenCalledTimes(native && !retry ? 1 : 0)
      expect(children.length).toBe(index + (retry ? 2 : 1))
      const kills = vi.mocked(process.kill).mock.calls.filter(([, signal]) => signal !== 0)
      expect(kills).toEqual(started && !native ? [[900]] : [])
    }
  )
}

it.each([
  ['ERR_ORCA_WORKER_UNAVAILABLE', false],
  [workerHost.WORKER_CHILD_ABANDONED_CODE, false],
  [workerHost.WORKER_CHILD_ABANDONED_CODE, true]
])('ends a native tree from main when no worker can (%s, root exited: %s)', async (code, exits) => {
  const { children } = setup()
  const lookup = Promise.withResolvers<never>()
  vi.spyOn(workerHost, 'queryWindowsDiscovery').mockReturnValue(lookup.promise)
  const taskkill = new ChildProcess()
  const launch = vi.spyOn(treeKill, 'launchSystemTaskkill').mockReturnValue(taskkill)
  const root = Object.assign(new ChildProcess(), { pid: 900, kill: () => true })
  const tree = treeKill.startWindowsTreeKill(root, 900, () => {})
  children[0].receive({ type: 'spawn-error', id: 0, error: { message: 'lost', code } })
  if (exits) {
    Object.assign(root, { exitCode: 0 })
  }
  lookup.reject(new Error('Discovery worker unavailable'))
  await vi.advanceTimersByTimeAsync(0)
  taskkill.emit('close', 0, null)
  expect(await tree.settled).toBe(exits ? 'unverifiable' : 'exited')
  expect(launch).toHaveBeenCalledTimes(exits ? 0 : 1)
})
