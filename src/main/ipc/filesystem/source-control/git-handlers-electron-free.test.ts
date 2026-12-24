import { execFileSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { IpcMainInvokeEvent } from 'electron'
import type { IpcHandleListener, IpcHandleRegistrar } from '../../lazy-ipc-handle-group'
import type { Store } from '../../../persistence/loading-store/store'
import {
  setAllWindowBroadcaster,
  setShownVisibleWindowChecker
} from '../../../host/full-window-broadcast-port'
import { installRealWorkerThreadChildProcesses } from '../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { createSenderScopedRequestCancellations } from '../../renderer-requests/sender-scoped-request-cancellation'
import { createFilesystemHandlerContext } from '../filesystem-handler-context'

vi.mock('electron', () => {
  throw new Error('Git handlers and WSL re-ask deferrals must not import Electron')
})

const { registerFilesystemGitAbortHandlers } = await import('./filesystem-git-abort-handlers')
const { registerFilesystemGitAtRiskLocalFilesHandlers } =
  await import('./filesystem-git-at-risk-local-files-handlers')
const { registerFilesystemGitCommitGenerationHandlers } =
  await import('./filesystem-git-commit-generation-handlers')
const { registerFilesystemGitCommitHandlers } = await import('./filesystem-git-commit-handlers')
const { registerFilesystemGitDiffHandlers } = await import('./filesystem-git-diff-handlers')
const { registerFilesystemGitHistoryHandlers } = await import('./filesystem-git-history-handlers')
const { registerFilesystemGitIndexHandlers } = await import('./filesystem-git-index-handlers')
const { registerFilesystemGitModelDiscoveryHandlers } =
  await import('./filesystem-git-model-discovery-handlers')
const { registerFilesystemGitPullRequestGenerationHandlers } =
  await import('./filesystem-git-pull-request-generation-handlers')
const { registerFilesystemGitRebaseHandlers } = await import('./filesystem-git-rebase-handlers')
const { registerFilesystemGitStatusHandlers } = await import('./filesystem-git-status-handlers')
const { registerFilesystemGitUrlHandlers } = await import('./filesystem-git-url-handlers')
const { registerFilesystemGitRemoteHandlers } =
  await import('../git-remote/filesystem-git-remote-handlers')
const { broadcastWhenWslDistroRunning, resetRendererReasksForTests } =
  await import('../../preflight/wsl-renderer-reask-deferrals')
const { noteWslDistrosRunning } = await import('../../../wsl/discovery/wsl-background-distro-gate')
const { disposeWslDeferredRunningRecheck } =
  await import('../../../wsl/discovery/wsl-deferred-running-recheck')

installRealWorkerThreadChildProcesses()

let tempDir: string | null = null

afterEach(() => {
  setAllWindowBroadcaster(null)
  setShownVisibleWindowChecker(null)
  resetRendererReasksForTests()
  disposeWslDeferredRunningRecheck()
  if (tempDir) {
    rmSync(tempDir, { recursive: true, force: true })
    tempDir = null
  }
})

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', ['-c', 'user.email=test@orca.local', '-c', 'user.name=Orca Test', ...args], {
    cwd
  })
}

function makeSenderEvent(senderId: number): {
  event: IpcMainInvokeEvent
  destroy: () => void
} {
  const emitter = new EventEmitter()
  let destroyed = false
  const sender = {
    id: senderId,
    isDestroyed: () => destroyed,
    on: (ev: string, fn: (...a: unknown[]) => void) => emitter.on(ev, fn),
    once: (ev: string, fn: (...a: unknown[]) => void) => emitter.once(ev, fn),
    off: (ev: string, fn: (...a: unknown[]) => void) => emitter.off(ev, fn),
    removeListener: (ev: string, fn: (...a: unknown[]) => void) => emitter.removeListener(ev, fn)
  }
  return {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Git handlers only read sender id and EventEmitter lifetime hooks.
    event: { sender } as unknown as IpcMainInvokeEvent,
    destroy: () => {
      destroyed = true
      emitter.emit('destroyed')
      emitter.removeAllListeners()
    }
  }
}

it('loads all 16 git handler modules without Electron and runs status, stage, diff, commit, and path refusal', async () => {
  tempDir = realpathSync(mkdtempSync(join(tmpdir(), 'orca-git-electron-free-')))
  const repoPath = join(tempDir, 'repo')
  const outsidePath = join(tempDir, 'outside')
  execFileSync('git', ['init', '-q', '-b', 'main', repoPath])
  git(repoPath, 'config', 'user.email', 'test@orca.local')
  git(repoPath, 'config', 'user.name', 'Orca Test')
  writeFileSync(join(repoPath, 'file.txt'), 'line-1\n')
  git(repoPath, 'add', '.')
  git(repoPath, 'commit', '-qm', 'init')
  writeFileSync(join(repoPath, 'file.txt'), 'line-1\nline-2\n')

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: local git handlers read only repo lookup and settings from the store.
  const store = {
    getRepos: () => [{ id: 'repo-1', path: repoPath, name: 'repo' }],
    getRepo: (id: string) =>
      id === 'repo-1' ? { id: 'repo-1', path: repoPath, name: 'repo' } : undefined,
    getWorktreeMetaForHost: () => undefined,
    getFolderWorkspaces: () => [],
    getSettings: () => ({})
  } as unknown as Store

  const handlers = new Map<string, IpcHandleListener>()
  const registrar: IpcHandleRegistrar = {
    handle: (channel, listener) => {
      handlers.set(channel, listener)
    }
  }
  const context = createFilesystemHandlerContext(
    store,
    undefined,
    createSenderScopedRequestCancellations(),
    createSenderScopedRequestCancellations()
  )

  registerFilesystemGitStatusHandlers(context, registrar)
  registerFilesystemGitHistoryHandlers(context, registrar)
  registerFilesystemGitAtRiskLocalFilesHandlers(context, registrar)
  registerFilesystemGitRebaseHandlers(context, registrar)
  registerFilesystemGitAbortHandlers(context, registrar)
  registerFilesystemGitCommitHandlers(context, registrar)
  registerFilesystemGitRemoteHandlers(context, registrar)
  registerFilesystemGitDiffHandlers(context, registrar)
  registerFilesystemGitIndexHandlers(context, registrar)
  registerFilesystemGitCommitGenerationHandlers(context, registrar)
  registerFilesystemGitModelDiscoveryHandlers(context, registrar)
  registerFilesystemGitPullRequestGenerationHandlers(context, registrar)
  registerFilesystemGitUrlHandlers(context, registrar)

  expect(handlers.size).toBe(51)

  const { event, destroy } = makeSenderEvent(42)
  try {
    const beforeStage = await handlers.get('git:status')!(event, { worktreePath: repoPath })
    expect(beforeStage).toMatchObject({
      entries: expect.arrayContaining([expect.objectContaining({ path: 'file.txt' })])
    })

    const diff = await handlers.get('git:diff')!(event, {
      worktreePath: repoPath,
      filePath: 'file.txt',
      staged: false,
      compareAgainstHead: true
    })
    expect(diff).toMatchObject({
      originalContent: 'line-1\n',
      modifiedContent: 'line-1\nline-2\n'
    })

    await handlers.get('git:stage')!(event, { worktreePath: repoPath, filePath: 'file.txt' })
    const commit = await handlers.get('git:commit')!(event, {
      worktreePath: repoPath,
      message: 'update file'
    })
    expect(commit).toMatchObject({ success: true })

    const afterCommit = await handlers.get('git:status')!(event, { worktreePath: repoPath })
    expect(afterCommit).toMatchObject({ entries: [] })

    await expect(handlers.get('git:status')!(event, { worktreePath: outsidePath })).rejects.toThrow(
      'Access denied'
    )

    expect(handlers.get('git:cancelStatus')!(event, { requestToken: 'tok-1' })).toBeUndefined()
  } finally {
    destroy()
  }
})

it('uses the injected broadcast and visibility ports in wsl-renderer-reask-deferrals without Electron', async () => {
  const sent: unknown[][] = []
  setAllWindowBroadcaster((channel, ...args) => sent.push([channel, ...args]))
  setShownVisibleWindowChecker(() => false)

  broadcastWhenWslDistroRunning('Ubuntu', 'git-status')
  expect(sent).toEqual([])

  noteWslDistrosRunning(['Ubuntu'])
  await Promise.resolve()
  expect(sent).toEqual([['preflight:wslDistroRunning', 'Ubuntu']])
})
