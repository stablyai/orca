import { execFileSync } from 'node:child_process'
import { cp, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MessageChannel, type MessagePort } from 'node:worker_threads'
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
      const match = /^\\\\wsl(?:\.localhost|\$)\\([^\\]+)/i.exec(targetPath)
      const distro = wslDistro ?? match?.[1]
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
import { BackendPortRpc, type BackendPort } from '../../shared/backend/backend-port-rpc'
import {
  BACKEND_RUNTIME_CLEANUP_CONNECTION_METHOD,
  BACKEND_RUNTIME_CORE_IPC_HOST_METHOD,
  BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD,
  BackendRuntimeCleanupConnectionParamsSchema,
  BackendRuntimeCoreIpcHostParamsSchema,
  BackendRuntimeCoreIpcInvokeParamsSchema,
  type BackendRuntimeCoreIpcHostParams
} from '../../shared/backend/backend-runtime-contract'
import * as churnProbe from '../diagnostics/main-thread-churn-probe'
import * as gitExecFile from '../git/command-runner/git-exec-file'
import * as gitStreamStdout from '../git/command-runner/git-stream-stdout'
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

const wrapPort = (port: MessagePort): BackendPort => ({
  postMessage: (msg) => port.postMessage(msg),
  onMessage: (fn) => (port.on('message', fn), () => port.off('message', fn)),
  onClose: (fn) => (port.on('close', fn), () => port.off('close', fn)),
  close: () => port.close()
})

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', ['-c', 'user.email=test@orca.local', '-c', 'user.name=Orca Test', ...args], {
    cwd
  })
}

async function initGitRepo(repoPath: string): Promise<void> {
  await mkdir(repoPath, { recursive: true })
  execFileSync('git', ['init', '-q', '-b', 'main', repoPath])
  git(repoPath, 'config', 'user.email', 'test@orca.local')
  git(repoPath, 'config', 'user.name', 'Orca Test')
  await writeFile(join(repoPath, 'file.txt'), 'line-1\n', 'utf8')
  git(repoPath, 'add', '.')
  git(repoPath, 'commit', '-qm', 'init')
}

async function createRealPortGitBackend(
  prefix: string,
  options?: { onHostAction?: (params: BackendRuntimeCoreIpcHostParams) => Promise<unknown> }
) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), prefix)))
  testState.dir = dir
  const store = createStore()
  const hostActions: BackendRuntimeCoreIpcHostParams[] = []
  const { port1, port2 } = new MessageChannel()

  let backendRpc: BackendPortRpc
  const callHost = (params: BackendRuntimeCoreIpcHostParams): Promise<unknown> =>
    backendRpc.call(BACKEND_RUNTIME_CORE_IPC_HOST_METHOD, params, new AbortController().signal)

  const coreIpcHost = createBackendCoreIpcHost({ sendToRenderer: () => {} })
  const registered = new Set<string>()
  const registrar = {
    ...coreIpcHost.registrar,
    handle: (ch: string, fn: Parameters<typeof coreIpcHost.registrar.handle>[1]) => {
      registered.add(ch)
      coreIpcHost.registrar.handle(ch, fn)
    }
  }
  const disposeFs = registerBackendFilesystemIpcHandlers({ registrar, store, callHost })

  backendRpc = new BackendPortRpc(
    wrapPort(port2),
    'test-backend',
    async (method, params, signal) => {
      if (method === BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD) {
        return coreIpcHost.invoke(BackendRuntimeCoreIpcInvokeParamsSchema.parse(params), signal)
      }
      if (method === BACKEND_RUNTIME_CLEANUP_CONNECTION_METHOD) {
        const { senderId } = BackendRuntimeCleanupConnectionParamsSchema.parse(params)
        if (senderId !== undefined) {
          coreIpcHost.cleanupSender(senderId)
        }
        return null
      }
      throw new Error(`Unexpected method: ${method}`)
    },
    () => {}
  )
  const mainRpc = new BackendPortRpc(
    wrapPort(port1),
    'test-main',
    async (method, params) => {
      expect(method).toBe(BACKEND_RUNTIME_CORE_IPC_HOST_METHOD)
      const parsed = BackendRuntimeCoreIpcHostParamsSchema.parse(params)
      hostActions.push(parsed)
      return options?.onHostAction ? options.onHostAction(parsed) : null
    },
    () => {}
  )

  return {
    dir,
    store,
    registered,
    hostActions,
    disposeFs,
    invoke: (
      channel: (typeof BACKEND_FILESYSTEM_IPC_INVOKE_CHANNELS)[number],
      senderId: number,
      args: unknown[]
    ) =>
      mainRpc.call(
        BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD,
        { channel, args, senderId },
        new AbortController().signal
      ),
    cleanupSender: (senderId: number) =>
      mainRpc.call(
        BACKEND_RUNTIME_CLEANUP_CONNECTION_METHOD,
        { connectionId: `desktop-renderer:${senderId}:1`, senderId },
        new AbortController().signal
      ),
    async close() {
      await disposeFs()
      coreIpcHost.dispose()
      mainRpc.close()
      backendRpc.close()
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
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Direct default-mode test invocation only passes sender id and lifetime hooks.
  const event = {
    sender: {
      id: 1,
      isDestroyed: () => false,
      on: vi.fn(),
      once: vi.fn(),
      off: vi.fn(),
      removeListener: vi.fn()
    }
  } as unknown as Parameters<IpcHandleListener>[0]
  return {
    channels: new Set(handlers.keys()),
    invoke: (channel: string, args: unknown[]) =>
      Promise.resolve(handlers.get(channel)!(event, ...args))
  }
}

beforeEach(() => {
  stoppedDistros.clear()
})

afterEach(() => {
  vi.restoreAllMocks()
})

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
    const commitOutcome = await fixture.invoke('git:commit', 11, [
      { worktreePath: repoPath, message: 'backend commit' }
    ])
    expect(commitOutcome).toMatchObject({ success: true })

    const afterCommit = await fixture.invoke('git:status', 11, [{ worktreePath: repoPath }])
    expect(afterCommit).toMatchObject({ entries: [] })

    const [backendOutsideErr, defaultOutsideErr] = await Promise.all([
      fixture
        .invoke('git:status', 11, [{ worktreePath: outsidePath }])
        .catch((e: Error) => e.message),
      direct.invoke('git:status', [{ worktreePath: outsidePath }]).catch((e: Error) => e.message)
    ])
    expect(backendOutsideErr).toBe(defaultOutsideErr)
    expect(backendOutsideErr).toContain('Access denied')

    const [backendEmptyMsgErr, defaultEmptyMsgErr] = await Promise.all([
      fixture
        .invoke('git:commit', 11, [{ worktreePath: repoPath, message: '   ' }])
        .catch((e: Error) => e.message),
      direct
        .invoke('git:commit', [{ worktreePath: repoPath, message: '   ' }])
        .catch((e: Error) => e.message)
    ])
    expect(backendEmptyMsgErr).toBe(defaultEmptyMsgErr)
    expect(backendEmptyMsgErr).toBe('Commit message is required')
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

    const holdStatusUntilAborted = () => {
      const started = Promise.withResolvers<AbortSignal>()
      vi.spyOn(statusRead, 'getStatus').mockImplementationOnce(async (_path, options) => {
        const signal = options?.signal
        if (!signal) {
          throw new Error('Expected AbortSignal from gitStatusCancellations')
        }
        started.resolve(signal)
        return new Promise((_, reject) => {
          signal.addEventListener(
            'abort',
            () => reject(Object.assign(new Error('Status aborted'), { name: 'AbortError' })),
            { once: true }
          )
        })
      })
      return started.promise
    }

    // 1. Explicit git:cancelStatus
    const explicitStarted = holdStatusUntilAborted()
    const explicitCall = fixture.invoke('git:status', 21, [
      { worktreePath: repoPath, requestToken: 'tok-explicit' }
    ])
    const explicitSignal = await explicitStarted
    expect(explicitSignal.aborted).toBe(false)
    await fixture.invoke('git:cancelStatus', 21, [{ requestToken: 'tok-explicit' }])
    await expect(explicitCall).rejects.toThrow('Status aborted')
    expect(explicitSignal.aborted).toBe(true)

    // 2. Window reload / close (cleanupSender -> synthetic sender destroyed -> abortWhenRendererGone)
    const reloadStarted = holdStatusUntilAborted()
    const reloadCall = fixture.invoke('git:status', 22, [
      { worktreePath: repoPath, requestToken: 'tok-reload' }
    ])
    const reloadSignal = await reloadStarted
    expect(reloadSignal.aborted).toBe(false)
    await fixture.cleanupSender(22)
    await expect(reloadCall).rejects.toThrow('Status aborted')
    expect(reloadSignal.aborted).toBe(true)

    // 3. Duplicate requestToken reuse aborts prior in-flight call
    const dupStarted = holdStatusUntilAborted()
    const dupFirst = fixture.invoke('git:status', 23, [
      { worktreePath: repoPath, requestToken: 'tok-dup' }
    ])
    const dupSignal = await dupStarted
    const dupSecond = fixture.invoke('git:status', 23, [
      { worktreePath: repoPath, requestToken: 'tok-dup' }
    ])
    await expect(dupFirst).rejects.toThrow('Status aborted')
    expect(dupSignal.aborted).toBe(true)
    await expect(dupSecond).resolves.toMatchObject({ entries: [] })

    // 4. Dispose clears all Git channels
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
  const fixture = await createRealPortGitBackend('backend-git-wsl-stopped-', {
    onHostAction: async (params) => {
      if (params.op === 'wslDistroReask' && failHostOp) {
        throw new Error('Main is quitting')
      }
      return null
    }
  })
  try {
    stoppedDistros.add('orca-qa-stopped')
    const spawnSpy = vi.spyOn(churnProbe, 'recordSubprocessSpawn')
    const wslPath = '\\\\wsl.localhost\\orca-qa-stopped\\home\\qa\\repo'

    await expect(fixture.invoke('git:status', 31, [{ worktreePath: wslPath }])).rejects.toThrow(
      'is not running'
    )
    await expect(
      fixture.invoke('git:branchCompare', 31, [{ worktreePath: wslPath, baseRef: 'main' }])
    ).rejects.toThrow('is not running')

    // Stopped distro stays stopped: zero Git subprocesses spawned, zero backend waits armed.
    expect(spawnSpy).not.toHaveBeenCalled()
    expect(hasWslDistroWorkDeferred(['renderer-reask:'])).toBe(false)
    await vi.waitFor(() => {
      expect(fixture.hostActions).toEqual([
        { op: 'wslDistroReask', distro: 'orca-qa-stopped', key: 'git-status' },
        { op: 'wslDistroReask', distro: 'orca-qa-stopped', key: 'git-branch-compare' }
      ])
    })

    // Host op failure triggers no retry loop; the next poll sends one new host op.
    fixture.hostActions.length = 0
    failHostOp = true
    await expect(fixture.invoke('git:status', 31, [{ worktreePath: wslPath }])).rejects.toThrow(
      'is not running'
    )
    await vi.waitFor(() => expect(fixture.hostActions).toHaveLength(1))
    await new Promise((resolve) => setTimeout(resolve, 25))
    expect(fixture.hostActions).toHaveLength(1)
    expect(hasWslDistroWorkDeferred(['renderer-reask:'])).toBe(false)

    failHostOp = false
    await expect(fixture.invoke('git:status', 31, [{ worktreePath: wslPath }])).rejects.toThrow(
      'is not running'
    )
    await vi.waitFor(() => expect(fixture.hostActions).toHaveLength(2))
  } finally {
    await fixture.close()
  }
})

it('matches default-mode IPC call count and Git subprocess count per status poll at N=10 and N=100 workspaces', async () => {
  const fixture = await createRealPortGitBackend('backend-git-scale-')
  try {
    const templateRepo = join(fixture.dir, 'template')
    await initGitRepo(templateRepo)
    const repoPaths: string[] = []
    await Promise.all(
      Array.from({ length: 100 }, async (_, index) => {
        const repoPath = join(fixture.dir, `ws-${index}`)
        await cp(templateRepo, repoPath, { recursive: true })
        repoPaths[index] = repoPath
      })
    )
    for (let i = 0; i < 100; i += 1) {
      fixture.store.addRepo(makeRepo({ id: `ws-${i}`, path: repoPaths[i]! }))
    }

    const direct = createDirectDefaultGitHandlers(fixture.store)
    const runBatch = async (
      n: number,
      runOne: (worktreePath: string) => Promise<unknown>
    ): Promise<number> => {
      let calls = 0
      const batchSize = 10
      for (let offset = 0; offset < n; offset += batchSize) {
        const slice = repoPaths.slice(offset, offset + batchSize)
        await Promise.all(
          slice.map(async (worktreePath) => {
            calls += 1
            await runOne(worktreePath)
          })
        )
      }
      return calls
    }

    // Warm lazy handler load once; disable upstream negative-cache TTL variance so each poll runs 1 Git status per workspace.
    const pollArgs = (worktreePath: string) => [{ worktreePath, includeUpstreamStatus: false }]
    await fixture.invoke('git:status', 41, pollArgs(repoPaths[0]!))
    await direct.invoke('git:status', pollArgs(repoPaths[0]!))

    const streamSpy = vi.spyOn(gitStreamStdout, 'gitStreamStdout')
    const execSpy = vi.spyOn(gitExecFile, 'gitExecFileAsync')
    const measure = async (
      n: number,
      runOne: (worktreePath: string) => Promise<unknown>
    ): Promise<{ calls: number; gitProcesses: number }> => {
      streamSpy.mockClear()
      execSpy.mockClear()
      const calls = await runBatch(n, runOne)
      return { calls, gitProcesses: streamSpy.mock.calls.length + execSpy.mock.calls.length }
    }

    for (const n of [10, 100]) {
      const backendCounts = await measure(n, (worktreePath) =>
        fixture.invoke('git:status', 41, pollArgs(worktreePath))
      )
      const defaultCounts = await measure(n, (worktreePath) =>
        direct.invoke('git:status', pollArgs(worktreePath))
      )
      expect(backendCounts.calls).toBe(n)
      expect(defaultCounts.calls).toBe(n)
      expect(backendCounts.gitProcesses).toBe(2 * n)
      expect(backendCounts.gitProcesses).toBe(defaultCounts.gitProcesses)
    }
  } finally {
    await fixture.close()
  }
}, 30_000)
