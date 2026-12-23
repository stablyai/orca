import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'

vi.mock('electron', () => {
  throw new Error('Backend tree expand performance test loaded Electron')
})
vi.mock('../window/app-window-routing', () => {
  throw new Error('Backend tree expand performance test loaded desktop window routing')
})
vi.mock('../ipc/filesystem/watcher-process/parcel-watcher-process', () => ({
  disposeWatcherProcessAndWait: async () => {}
}))

import { createFilesystemHandlerContext } from '../ipc/filesystem/filesystem-handler-context'
import { registerFilesystemReadAndSearchHandlersOn } from '../ipc/filesystem/reads/filesystem-read-ipc-registration'
import { createSenderScopedRequestCancellations } from '../ipc/renderer-requests/sender-scoped-request-cancellation'
import {
  closeTestStores,
  createStore,
  makeRepo,
  testState
} from '../persistence/persistence-test-harness'
import { createBackendCoreIpcHost, registerLazyBackendIpcGroup } from './backend-core-ipc-host'
import { registerBackendFilesystemIpcHandlers } from './backend-filesystem-ipc-registration'
import { connectBackendFilesystemPorts } from './backend-filesystem-port-test-harness'

afterEach(() => {
  vi.restoreAllMocks()
})

it('matches normal-mode IPC call count and payload bytes for a tree expand at 10 and 100 folders', async () => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'backend-reads-tree-expand-')))
  testState.dir = dir
  const store = createStore()
  const pair = connectBackendFilesystemPorts({
    createHost: createBackendCoreIpcHost,
    registerHandlers: registerBackendFilesystemIpcHandlers,
    store
  })
  try {
    const repoDir = join(dir, 'repo')
    await mkdir(repoDir, { recursive: true })
    const folderPaths = await Promise.all(
      Array.from({ length: 100 }, async (_, index) => {
        const folder = join(repoDir, `folder-${String(index).padStart(3, '0')}`)
        await mkdir(folder, { recursive: true })
        await Promise.all([
          writeFile(join(folder, 'index.ts'), 'export const ok = true\n', 'utf8'),
          writeFile(join(folder, 'README.md'), '# Folder\n', 'utf8')
        ])
        return folder
      })
    )
    store.addRepo(makeRepo({ id: 'tree-repo', path: repoDir }))

    const normalHost = createBackendCoreIpcHost()
    const normalContext = createFilesystemHandlerContext(
      store,
      undefined,
      createSenderScopedRequestCancellations(),
      createSenderScopedRequestCancellations()
    )
    registerFilesystemReadAndSearchHandlersOn(normalContext, normalHost.registrar, (chs, load) =>
      registerLazyBackendIpcGroup(normalHost.registrar, chs, load)
    )

    // Warm lazy handler load in both modes before measuring tree expand.
    await pair.invoke('fs:readDir', 1, [{ dirPath: repoDir }])
    await normalHost.invoke(
      { channel: 'fs:readDir', args: [{ dirPath: repoDir }], senderId: 1 },
      new AbortController().signal
    )

    const measureExpand = async (
      folderCount: number,
      readDir: (dirPath: string) => Promise<unknown>
    ) => {
      let calls = 0
      let bytes = 0
      const measureOne = async (target: string) => {
        calls += 1
        const entries = await readDir(target)
        bytes += Buffer.byteLength(JSON.stringify(entries), 'utf8')
        return entries
      }
      const rootEntries = await measureOne(repoDir)
      const folderEntries: unknown[] = []
      for (let i = 0; i < folderCount; i += 10) {
        const batch = await Promise.all(folderPaths.slice(i, i + 10).map(measureOne))
        folderEntries.push(...batch)
      }
      return { calls, bytes, rootEntries, folderEntries }
    }

    for (const folderCount of [10, 100]) {
      const backend = await measureExpand(folderCount, (dirPath) =>
        pair.invoke('fs:readDir', 1, [{ dirPath }])
      )
      const normal = await measureExpand(folderCount, (dirPath) =>
        normalHost.invoke(
          { channel: 'fs:readDir', args: [{ dirPath }], senderId: 1 },
          new AbortController().signal
        )
      )
      expect(backend.calls).toBe(folderCount + 1)
      expect(backend.calls).toBe(normal.calls)
      expect(backend.bytes).toBeGreaterThan(0)
      expect(backend.bytes).toBe(normal.bytes)
      expect(backend.rootEntries).toEqual(normal.rootEntries)
      expect(backend.folderEntries).toEqual(normal.folderEntries)
    }
    normalHost.dispose()
  } finally {
    await pair.close()
    await closeTestStores()
    await rm(dir, { recursive: true, force: true })
  }
}, 30_000)
