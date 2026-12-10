import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ root: '' }))
vi.mock('../file-target', () => ({
  requireLocalRuntimeFileRoute: () => ({ kind: 'local' }),
  requireRuntimeFileProvider: () => {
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
import type { watchFileExplorerInWatcherProcess } from './file-watcher-host'
import type { RuntimeStore } from '../../construction/runtime-store-contract'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the mocked authorized-path resolver receives it.
const unreadStore = {} as RuntimeStore

describe('RuntimeFileWatches on a WSL host Windows-drive root', () => {
  let root: string
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'orca-drvfs-watch-'))
    state.root = root
  })
  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  function watchesFor(isWindowsDriveRoot: boolean) {
    const watchInWatcherProcess = vi.fn<typeof watchFileExplorerInWatcherProcess>(
      async () => async () => undefined
    )
    const host = {
      getRuntimeId: () => `runtime-${Math.random()}`,
      requireStore: () => unreadStore,
      resolveRuntimeFileTarget: (): never => {
        throw new Error('unused')
      }
    }
    const watches = new RuntimeFileWatches(host, {
      isWindowsDriveRoot: async () => isWindowsDriveRoot,
      watchInWatcherProcess
    })
    return { watches, watchInWatcherProcess }
  }

  it.skipIf(process.platform === 'win32')(
    'skips the native subscription on a drvfs root and still resolves a release',
    async () => {
      const { watches, watchInWatcherProcess } = watchesFor(true)
      const callback = vi.fn()
      const release = await watches.watchFileExplorer('wt', callback)
      expect(watchInWatcherProcess).not.toHaveBeenCalled()
      await release()
      expect(callback).not.toHaveBeenCalled()
    }
  )

  it.skipIf(process.platform === 'win32')('subscribes natively on an ordinary root', async () => {
    const { watches, watchInWatcherProcess } = watchesFor(false)
    const release = await watches.watchFileExplorer('wt', vi.fn())
    expect(watchInWatcherProcess).toHaveBeenCalledWith(
      root,
      expect.any(Function),
      expect.any(Function),
      undefined
    )
    await release()
  })
})
