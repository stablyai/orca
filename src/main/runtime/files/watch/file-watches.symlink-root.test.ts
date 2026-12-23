import { mkdir, mkdtemp, realpath, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { FsChangeEvent } from '../../../../shared/file-watch/filesystem-change-event'
import type { RuntimeStore } from '../../construction/runtime-store-contract'

const state = vi.hoisted(() => ({ root: '' }))
vi.mock('./file-watcher-host', () => ({
  watchFileExplorerInWatcherProcess: vi.fn(async () => async () => undefined),
  closeFileExplorerWatcherInWatcherProcess: vi.fn(async () => undefined)
}))
vi.mock('../file-target', () => ({
  requireLocalRuntimeFileRoute: () => ({ kind: 'local' }),
  runtimeFileSshTargetId: () => undefined,
  resolveFileExplorerPath: async () => ({ path: state.root, executionHostId: 'local' })
}))
vi.mock('../chat-scratch-file-root', () => ({
  resolveRuntimeAuthorizedPath: (path: string) => realpath(path)
}))

import { RuntimeFileWatches } from './file-watches'
import { watchFileExplorerInWatcherProcess } from './file-watcher-host'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the mocked authorized-path resolver receives it.
const unreadStore = {} as RuntimeStore

let sandbox: string
beforeEach(async () => {
  sandbox = await realpath(await mkdtemp(join(tmpdir(), 'orca-symlink-watch-')))
})
afterEach(() => rm(sandbox, { recursive: true, force: true }))

it.skipIf(process.platform === 'win32')(
  'reports events under a symlinked workspace in the spelling of the workspace path',
  async () => {
    await mkdir(join(sandbox, 'real', 'repo'), { recursive: true })
    await symlink(join(sandbox, 'real'), join(sandbox, 'link'))
    state.root = join(sandbox, 'link', 'repo')
    const batches: FsChangeEvent[][] = []
    const watches = new RuntimeFileWatches({
      getRuntimeId: () => 'runtime',
      requireStore: () => unreadStore,
      resolveRuntimeFileTarget: (): never => {
        throw new Error('unused')
      }
    })
    const release = await watches.watchFileExplorer('wt', (events) => batches.push(events))

    const [watchedRoot, emit] = vi.mocked(watchFileExplorerInWatcherProcess).mock.calls[0]
    expect(watchedRoot).toBe(join(sandbox, 'real', 'repo'))
    emit([
      { kind: 'update', absolutePath: join(watchedRoot, 'src', 'a.ts') },
      { kind: 'overflow', absolutePath: watchedRoot }
    ])
    expect(batches).toEqual([
      [
        { kind: 'update', absolutePath: join(sandbox, 'link', 'repo', 'src', 'a.ts') },
        { kind: 'overflow', absolutePath: join(sandbox, 'link', 'repo') }
      ]
    ])
    await release()
  }
)
