import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { simulateWslHostDrive } from '../../terminal/launch/wsl-host-drive-test-harness'

const state = vi.hoisted(() => ({ root: '' }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  const { wslHostDriveMountInfo } =
    await import('../../terminal/launch/wsl-host-drive-test-harness')
  const readFile = (...args: Parameters<typeof actual.readFile>) =>
    args[0] === '/proc/self/mountinfo'
      ? Promise.resolve(wslHostDriveMountInfo.text)
      : actual.readFile(...args)
  return { ...actual, default: { ...actual, readFile }, readFile }
})
vi.mock('./file-watcher-host', () => ({
  watchFileExplorerInWatcherProcess: vi.fn(async () => async () => undefined),
  closeFileExplorerWatcherInWatcherProcess: vi.fn(async () => undefined)
}))
vi.mock('../file-target', () => ({
  requireLocalRuntimeFileRoute: () => ({ kind: 'local' }),
  requireRuntimeReadFileProvider: () => {
    throw new Error('unused')
  },
  runtimeFileSshTargetId: () => undefined,
  resolveFileExplorerPath: async (_host: unknown, _selector: string, relativePath: string) => ({
    worktree: { path: state.root },
    path: relativePath ? join(state.root, relativePath) : state.root,
    executionHostId: 'local'
  })
}))
vi.mock('../chat-scratch-file-root', () => ({
  resolveRuntimeAuthorizedPath: async (path: string) => path
}))

import { RuntimeFileWatches } from './file-watches'
import { watchFileExplorerInWatcherProcess } from './file-watcher-host'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the mocked authorized-path resolver receives it.
const unreadStore = {} as RuntimeStore

describe('RuntimeFileWatches on a WSL host', () => {
  let sandbox: string
  let restore: () => void
  beforeEach(async () => {
    sandbox = await realpath(await mkdtemp(join(tmpdir(), 'orca-drvfs-watch-')))
    await mkdir(join(sandbox, 'mnt-c', 'app'), { recursive: true })
    await mkdir(join(sandbox, 'home', 'app'), { recursive: true })
    restore = simulateWslHostDrive(join(sandbox, 'mnt-c'))
    vi.mocked(watchFileExplorerInWatcherProcess).mockClear()
  })
  afterEach(async () => {
    restore()
    await rm(sandbox, { recursive: true, force: true })
  })

  const watch = (root: string) => {
    state.root = root
    const watches = new RuntimeFileWatches({
      getRuntimeId: () => `runtime-${Math.random()}`,
      requireStore: () => unreadStore,
      resolveRuntimeFileTarget: (): never => {
        throw new Error('unused')
      }
    })
    return watches.watchFileExplorer('wt', vi.fn())
  }

  it('skips the native subscription on a Windows-drive root', async () => {
    const release = await watch(join(sandbox, 'mnt-c', 'app'))
    expect(watchFileExplorerInWatcherProcess).not.toHaveBeenCalled()
    await release()
  })

  it('subscribes natively on a distro folder', async () => {
    const release = await watch(join(sandbox, 'home', 'app'))
    expect(watchFileExplorerInWatcherProcess).toHaveBeenCalledTimes(1)
    await release()
  })
})
