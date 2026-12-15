import { beforeEach, expect, it, vi } from 'vitest'
import type { IpcMainInvokeEvent } from 'electron'
import type { IpcHandleListener, IpcHandleRegistrar } from '../../lazy-ipc-handle-group'
import type { FilesystemHandlerContext } from '../filesystem-handler-context'
import { registerSymlinkReadHandlers } from './filesystem-symlink-read-handlers'

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }))
vi.mock('../access/local-file-access-resolution', () => ({
  resolveDesktopAuthorizedPath: vi.fn()
}))
vi.mock('../../../filesystem/local-file-io/filesystem-symlink-ancestor', () => ({
  findSymlinkBelowRoot: vi.fn(),
  resolveSymlinkedFilesBelowRoot: vi.fn(async (_root: string, filePaths: string[]) =>
    filePaths.map(() => null)
  )
}))

const { resolveDesktopAuthorizedPath } = await import('../access/local-file-access-resolution')
const { resolveSymlinkedFilesBelowRoot } =
  await import('../../../filesystem/local-file-io/filesystem-symlink-ancestor')

const handlers = new Map<string, IpcHandleListener>()
const ipc: IpcHandleRegistrar = { handle: (channel, listener) => handlers.set(channel, listener) }
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mocked authorization only passes the store through.
registerSymlinkReadHandlers({ store: {} } as FilesystemHandlerContext, ipc)
const resolveSymlinkedFiles = (filePaths: string[]): unknown =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler never reads its event.
  handlers.get('fs:resolveSymlinkedFiles')?.({} as IpcMainInvokeEvent, {
    rootPath: '/repo',
    filePaths
  })

beforeEach(() => {
  vi.clearAllMocks()
})

it('authorizes the root once for a batch of tab files', async () => {
  vi.mocked(resolveDesktopAuthorizedPath).mockResolvedValue('/repo')
  const filePaths = Array.from({ length: 200 }, (_, index) => `/repo/file-${index}.md`)

  await expect(resolveSymlinkedFiles(filePaths)).resolves.toHaveLength(200)
  expect(resolveDesktopAuthorizedPath).toHaveBeenCalledTimes(1)
  expect(resolveDesktopAuthorizedPath).toHaveBeenCalledWith('/repo', {})
  expect(resolveSymlinkedFilesBelowRoot).toHaveBeenCalledExactlyOnceWith('/repo', filePaths)
})

it('probes no file below a root that is not authorized', async () => {
  vi.mocked(resolveDesktopAuthorizedPath).mockRejectedValue(new Error('Access denied'))

  await expect(resolveSymlinkedFiles(['/repo/link.md'])).rejects.toThrow('Access denied')
  expect(resolveSymlinkedFilesBelowRoot).not.toHaveBeenCalled()
})
