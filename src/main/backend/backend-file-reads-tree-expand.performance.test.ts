import { MessagePort } from 'node:worker_threads'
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

afterEach(() => vi.restoreAllMocks())

it('matches normal-mode IPC call count and payload bytes for a tree expand at 10 and 100 folders', async () => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'backend-reads-tree-expand-')))
  testState.dir = dir
  const store = createStore()
  const pair = connectBackendFilesystemPorts({
    createHost: createBackendCoreIpcHost,
    registerHandlers: registerBackendFilesystemIpcHandlers,
    store
  })
  const normalHost = createBackendCoreIpcHost()
  try {
    const repoDir = join(dir, 'repo')
    await mkdir(repoDir, { recursive: true })
    const folderPaths = await Promise.all(
      Array.from({ length: 100 }, async (_, i) => {
        const folder = join(repoDir, `folder-${String(i).padStart(3, '0')}`)
        await mkdir(folder, { recursive: true })
        await Promise.all([
          writeFile(join(folder, 'index.ts'), 'export const ok = true\n', 'utf8'),
          writeFile(join(folder, 'README.md'), '# Folder\n', 'utf8')
        ])
        return folder
      })
    )
    store.addRepo(makeRepo({ id: 'tree-repo', path: repoDir }))
    const ctx = createFilesystemHandlerContext(
      store,
      undefined,
      createSenderScopedRequestCancellations(),
      createSenderScopedRequestCancellations()
    )
    registerFilesystemReadAndSearchHandlersOn(ctx, normalHost.registrar, (chs, load) =>
      registerLazyBackendIpcGroup(normalHost.registrar, chs, load)
    )
    const normalRead = (dirPath: string) =>
      normalHost.invoke(
        { channel: 'fs:readDir', args: [{ dirPath }], senderId: 1 },
        new AbortController().signal
      )
    await pair.invoke('fs:readDir', 1, [{ dirPath: repoDir }])
    await normalRead(repoDir)

    const postMsgSpy = vi.spyOn(MessagePort.prototype, 'postMessage')
    const normalSpy = vi.spyOn(normalHost, 'invoke')
    const expand = async (n: number, readDir: (p: string) => Promise<unknown>) => {
      let bytes = 0
      const one = async (p: string) => {
        const entries = await readDir(p)
        bytes += Buffer.byteLength(JSON.stringify(entries), 'utf8')
        return entries
      }
      const root = await one(repoDir)
      const kids: unknown[] = []
      for (let i = 0; i < n; i += 10) {
        kids.push(...(await Promise.all(folderPaths.slice(i, i + 10).map(one))))
      }
      return { bytes, root, kids }
    }
    const isRpc = (m: unknown) =>
      typeof m === 'object' && m !== null && ('method' in m || 'ok' in m || 'ack' in m)
    for (const n of [10, 100]) {
      postMsgSpy.mockClear()
      const backend = await expand(n, (dirPath) => pair.invoke('fs:readDir', 1, [{ dirPath }]))
      const portMsgs = postMsgSpy.mock.calls.filter(([m]) => isRpc(m)).length
      normalSpy.mockClear()
      const normal = await expand(n, normalRead)
      // 1 request + 1 reply + 1 credit ack per fs:readDir on the MessagePort, zero extra host actions.
      expect(portMsgs).toBe((n + 1) * 3)
      expect(pair.hostActions).toEqual([])
      expect(normalSpy).toHaveBeenCalledTimes(n + 1)
      expect(backend.bytes).toBeGreaterThan(0)
      expect(backend).toEqual(normal)
    }
  } finally {
    normalHost.dispose()
    await pair.close()
    await closeTestStores()
    await rm(dir, { recursive: true, force: true })
  }
})
