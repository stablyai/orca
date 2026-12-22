import { execFileSync } from 'node:child_process'
import { cp, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as WslUncAccessGate from '../wsl/filesystem/wsl-unc-access-gate'

const { stoppedDistros } = vi.hoisted(() => ({ stoppedDistros: new Set<string>() }))

vi.mock('electron', () => {
  throw new Error('Backend Git handlers loaded Electron')
})
vi.mock('../window/app-window-routing', () => {
  throw new Error('Backend Git handlers loaded desktop window routing')
})
vi.mock('../ipc/filesystem/watcher-process/parcel-watcher-process', () => ({
  subscribeViaWatcherProcess: vi.fn(async () => ({ unsubscribe: vi.fn(async () => {}) })),
  disposeWatcherProcess: vi.fn(),
  disposeWatcherProcessAndWait: vi.fn(async () => {}),
  setSharedWatcherDeliveryStallListener: vi.fn()
}))
vi.mock('../wsl/filesystem/wsl-unc-access-gate', async (importOriginal) => {
  const actual = await importOriginal<typeof WslUncAccessGate>()
  return {
    ...actual,
    assertWslUncPathRunning: vi.fn(async (targetPath: string, wslDistro?: string) => {
      const distro = wslDistro ?? /^\\\\wsl(?:\.localhost|\$)\\([^\\]+)/i.exec(targetPath)?.[1]
      if (distro && stoppedDistros.has(distro.toLowerCase())) {
        throw new actual.WslDistroStoppedError(distro)
      }
      return actual.assertWslUncPathRunning(targetPath, wslDistro)
    })
  }
})

import {
  BACKEND_FILESYSTEM_IPC_INVOKE_CHANNELS,
  BACKEND_GIT_IPC_INVOKE_CHANNELS
} from '../../shared/backend/backend-filesystem-ipc-channels'
import type { BackendRuntimeCoreIpcHostParams } from '../../shared/backend/backend-runtime-contract'
import * as churnProbe from '../diagnostics/main-thread-churn-probe'
import * as gitExecFile from '../git/command-runner/git-exec-file'
import * as gitStreamStdout from '../git/command-runner/git-stream-stdout'
import { invalidateGitReadCaches } from '../git/source-control/git-read-cache-invalidation'
import * as statusRead from '../git/source-control/status/status-read'
import { createFilesystemHandlerContext } from '../ipc/filesystem/filesystem-handler-context'
import { registerFilesystemGitHandlersOn } from '../ipc/filesystem/source-control/filesystem-git-ipc-registration'
import type { IpcHandleListener, IpcHandleRegistrar } from '../ipc/lazy-ipc-handle-group'
import { createSenderScopedRequestCancellations } from '../ipc/renderer-requests/sender-scoped-request-cancellation'
import {
  closeTestStores,
  createStore,
  makeRepo,
  testState
} from '../persistence/persistence-test-harness'
import { hasWslDistroWorkDeferred } from '../wsl/discovery/wsl-distro-deferred-work'
import { createBackendCoreIpcHost, registerLazyBackendIpcGroup } from './backend-core-ipc-host'
import { registerBackendFilesystemIpcHandlers } from './backend-filesystem-ipc-registration'
import { connectBackendFilesystemPorts } from './backend-filesystem-port-test-harness'

async function initGitRepo(repoPath: string): Promise<void> {
  await mkdir(repoPath, { recursive: true })
  const run = (...args: string[]) => execFileSync('git', args, { cwd: repoPath })
  execFileSync('git', ['init', '-q', '-b', 'main', repoPath])
  run('config', 'user.email', 't@orca.local')
  run('config', 'user.name', 'Orca')
  await writeFile(join(repoPath, 'file.txt'), 'line-1\n', 'utf8')
  run('add', '.')
  run('commit', '-qm', 'init')
}

async function createRealPortGitBackend(
  prefix: string,
  onHostAction?: (params: BackendRuntimeCoreIpcHostParams) => Promise<unknown>
) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), prefix)))
  testState.dir = dir
  const store = createStore()
  const pair = connectBackendFilesystemPorts({
    createHost: createBackendCoreIpcHost,
    registerHandlers: registerBackendFilesystemIpcHandlers,
    store,
    onHostAction
  })
  return {
    dir,
    store,
    ...pair,
    async close() {
      await pair.close()
      await closeTestStores()
      await rm(dir, { recursive: true, force: true })
    }
  }
}

function createDirectDefaultGitHandlers(store: ReturnType<typeof createStore>) {
  const handlers = new Map<string, IpcHandleListener>()
  const registrar: IpcHandleRegistrar & { removeHandler: (ch: string) => void } = {
    handle: (ch, fn) => handlers.set(ch, fn),
    removeHandler: (ch) => handlers.delete(ch)
  }
  const context = createFilesystemHandlerContext(
    store,
    undefined,
    createSenderScopedRequestCancellations(),
    createSenderScopedRequestCancellations()
  )
  registerFilesystemGitHandlersOn(context, registrar, (channels, load) =>
    registerLazyBackendIpcGroup(registrar, channels, load)
  )
  const noop = vi.fn()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Direct default-mode test invocation only passes sender id and lifetime hooks.
  const event = {
    sender: {
      id: 1,
      isDestroyed: () => false,
      on: noop,
      once: noop,
      off: noop,
      removeListener: noop
    }
  } as unknown as Parameters<IpcHandleListener>[0]
  return {
    channels: new Set(handlers.keys()),
    invoke: (channel: string, args: unknown[]) =>
      Promise.resolve(handlers.get(channel)!(event, ...args))
  }
}

beforeEach(() => stoppedDistros.clear())
afterEach(() => vi.restoreAllMocks())

it('runs status, diff, stage, commit, and path refusal through real ports with identical results and errors to default mode', async () => {
  const fixture = await createRealPortGitBackend('backend-git-crud-')
  try {
    expect(BACKEND_GIT_IPC_INVOKE_CHANNELS).toHaveLength(51)
    expect(fixture.registered).toEqual(new Set(BACKEND_FILESYSTEM_IPC_INVOKE_CHANNELS))
    for (const laterPr of ['fs:readFile', 'fs:writeFile', 'notebook:start']) {
      expect(fixture.registered.has(laterPr)).toBe(false)
    }

    const repoPath = join(fixture.dir, 'repo')
    const outsidePath = join(fixture.dir, 'outside')
    await initGitRepo(repoPath)
    await mkdir(outsidePath, { recursive: true })
    fixture.store.addRepo(makeRepo({ id: 'repo-1', path: repoPath }))

    const direct = createDirectDefaultGitHandlers(fixture.store)
    expect(direct.channels).toEqual(new Set(BACKEND_GIT_IPC_INVOKE_CHANNELS))

    await writeFile(join(repoPath, 'file.txt'), 'line-1\nline-2\n', 'utf8')
    const [backendStatus, defaultStatus] = await Promise.all([
      fixture.invoke('git:status', 11, [{ worktreePath: repoPath }]),
      direct.invoke('git:status', [{ worktreePath: repoPath }])
    ])
    expect(backendStatus).toEqual(defaultStatus)
    expect(backendStatus).toMatchObject({
      entries: expect.arrayContaining([expect.objectContaining({ path: 'file.txt' })])
    })

    const diffArgs = {
      worktreePath: repoPath,
      filePath: 'file.txt',
      staged: false,
      compareAgainstHead: true
    }
    const [backendDiff, defaultDiff] = await Promise.all([
      fixture.invoke('git:diff', 11, [diffArgs]),
      direct.invoke('git:diff', [diffArgs])
    ])
    expect(backendDiff).toEqual(defaultDiff)
    expect(backendDiff).toMatchObject({
      originalContent: 'line-1\n',
      modifiedContent: 'line-1\nline-2\n'
    })

    await fixture.invoke('git:stage', 11, [{ worktreePath: repoPath, filePath: 'file.txt' }])
    expect(
      await fixture.invoke('git:commit', 11, [
        { worktreePath: repoPath, message: 'backend commit' }
      ])
    ).toMatchObject({ success: true })
    expect(await fixture.invoke('git:status', 11, [{ worktreePath: repoPath }])).toMatchObject({
      entries: []
    })

    const msg = (p: Promise<unknown>) => p.catch((e: Error) => e.message)
    const [bOutside, dOutside, bEmpty, dEmpty] = await Promise.all([
      msg(fixture.invoke('git:status', 11, [{ worktreePath: outsidePath }])),
      msg(direct.invoke('git:status', [{ worktreePath: outsidePath }])),
      msg(fixture.invoke('git:commit', 11, [{ worktreePath: repoPath, message: '   ' }])),
      msg(direct.invoke('git:commit', [{ worktreePath: repoPath, message: '   ' }]))
    ])
    expect(bOutside).toBe(dOutside)
    expect(bOutside).toContain('Access denied')
    expect(bEmpty).toBe(dEmpty)
    expect(bEmpty).toBe('Commit message is required')
  } finally {
    await fixture.close()
  }
})

it('aborts in-flight git:status on explicit cancel, duplicate token, window reload/close, and clears channels on dispose', async () => {
  const fixture = await createRealPortGitBackend('backend-git-cancel-')
  try {
    const repoPath = join(fixture.dir, 'repo')
    await initGitRepo(repoPath)
    fixture.store.addRepo(makeRepo({ id: 'repo-1', path: repoPath }))

    const holdStatus = () => {
      const started = Promise.withResolvers<AbortSignal>()
      vi.spyOn(statusRead, 'getStatus').mockImplementationOnce(async (_p, opts) => {
        const signal = opts?.signal
        if (!signal) {
          throw new Error('Expected AbortSignal')
        }
        started.resolve(signal)
        return new Promise((_, reject) =>
          signal.addEventListener(
            'abort',
            () => reject(Object.assign(new Error('Status aborted'), { name: 'AbortError' })),
            { once: true }
          )
        )
      })
      return started.promise
    }

    const assertCancel = async (
      senderId: number,
      token: string,
      trigger: () => Promise<unknown>
    ) => {
      const started = holdStatus()
      const call = fixture.invoke('git:status', senderId, [
        { worktreePath: repoPath, requestToken: token }
      ])
      const aborted = expect(call).rejects.toThrow('Status aborted')
      const sig = await started
      const after = await trigger()
      await aborted
      expect(sig.aborted).toBe(true)
      return after
    }

    await assertCancel(21, 't1', () =>
      fixture.invoke('git:cancelStatus', 21, [{ requestToken: 't1' }])
    )
    await assertCancel(22, 't2', () => fixture.cleanupSender(22))
    await expect(
      assertCancel(23, 't3', () =>
        fixture.invoke('git:status', 23, [{ worktreePath: repoPath, requestToken: 't3' }])
      )
    ).resolves.toMatchObject({ entries: [] })

    await fixture.disposeFs()
    await expect(fixture.invoke('git:status', 23, [{ worktreePath: repoPath }])).rejects.toThrow(
      'not registered'
    )
  } finally {
    await fixture.close()
  }
})

it('keeps a stopped WSL distro stopped, arms no backend wait/timer, delegates via wslDistroReask host op, and has no retry loop on host failure', async () => {
  let failHostOp = false
  const fixture = await createRealPortGitBackend('backend-git-wsl-stopped-', async (params) => {
    if (params.op === 'wslDistroReask' && failHostOp) {
      throw new Error('Main is quitting')
    }
    return null
  })
  try {
    stoppedDistros.add('orca-qa-stopped')
    const spawnSpy = vi.spyOn(churnProbe, 'recordSubprocessSpawn')
    const wslPath = '\\\\wsl.localhost\\orca-qa-stopped\\home\\qa\\repo'

    const wslStatus = () => fixture.invoke('git:status', 31, [{ worktreePath: wslPath }])
    await expect(wslStatus()).rejects.toThrow('is not running')
    await expect(
      fixture.invoke('git:branchCompare', 31, [{ worktreePath: wslPath, baseRef: 'main' }])
    ).rejects.toThrow('is not running')

    expect(spawnSpy).not.toHaveBeenCalled()
    expect(hasWslDistroWorkDeferred(['renderer-reask:'])).toBe(false)
    await vi.waitFor(() =>
      expect(fixture.hostActions).toEqual([
        { op: 'wslDistroReask', distro: 'orca-qa-stopped', key: 'git-status' },
        { op: 'wslDistroReask', distro: 'orca-qa-stopped', key: 'git-branch-compare' }
      ])
    )

    fixture.hostActions.length = 0
    failHostOp = true
    await expect(wslStatus()).rejects.toThrow('is not running')
    await vi.waitFor(() => expect(fixture.hostActions).toHaveLength(1))
    for (let i = 0; i < 4; i += 1) {
      await new Promise<void>((resolve) => setImmediate(resolve))
    }
    expect(fixture.hostActions).toHaveLength(1)
    expect(hasWslDistroWorkDeferred(['renderer-reask:'])).toBe(false)

    failHostOp = false
    await expect(wslStatus()).rejects.toThrow('is not running')
    await vi.waitFor(() => expect(fixture.hostActions).toHaveLength(2))
  } finally {
    await fixture.close()
  }
})

// Real git status across 100 cloned repos needs headroom above the 5s default timeout.
it('matches default-mode IPC call count and Git subprocess count per status poll at N=10 and N=100 workspaces', async () => {
  const fixture = await createRealPortGitBackend('backend-git-scale-')
  try {
    const templateRepo = join(fixture.dir, 'template')
    await initGitRepo(templateRepo)
    const repoPaths = await Promise.all(
      Array.from({ length: 100 }, async (_, index) => {
        const repoPath = join(fixture.dir, `ws-${index}`)
        await cp(templateRepo, repoPath, { recursive: true })
        return repoPath
      })
    )
    repoPaths.forEach((path, i) => fixture.store.addRepo(makeRepo({ id: `ws-${i}`, path })))

    const direct = createDirectDefaultGitHandlers(fixture.store)
    const pollArgs = (worktreePath: string) => [{ worktreePath, includeUpstreamStatus: false }]
    await fixture.invoke('git:status', 41, pollArgs(repoPaths[0]!))
    await direct.invoke('git:status', pollArgs(repoPaths[0]!))

    const streamSpy = vi.spyOn(gitStreamStdout, 'gitStreamStdout')
    const execSpy = vi.spyOn(gitExecFile, 'gitExecFileAsync')
    const measure = async (n: number, runOne: (p: string) => Promise<unknown>) => {
      invalidateGitReadCaches()
      streamSpy.mockClear()
      execSpy.mockClear()
      for (let i = 0; i < n; i += 10) {
        await Promise.all(repoPaths.slice(i, i + 10).map(runOne))
      }
      return { calls: n, gitProcesses: streamSpy.mock.calls.length + execSpy.mock.calls.length }
    }

    for (const n of [10, 100]) {
      const backendCounts = await measure(n, (p) => fixture.invoke('git:status', 41, pollArgs(p)))
      const defaultCounts = await measure(n, (p) => direct.invoke('git:status', pollArgs(p)))
      expect(backendCounts).toEqual({ calls: n, gitProcesses: 2 * n })
      expect(defaultCounts).toEqual(backendCounts)
    }
  } finally {
    await fixture.close()
  }
}, 30_000)
