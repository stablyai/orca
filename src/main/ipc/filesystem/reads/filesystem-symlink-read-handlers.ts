import { ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../../lazy-ipc-handle-group'
import {
  findSymlinkBelowRoot,
  resolveSymlinkedFilesBelowRoot
} from '../../../filesystem/local-file-io/filesystem-symlink-ancestor'
import { resolveDesktopAuthorizedPath } from '../access/local-file-access-resolution'
import type { FilesystemHandlerContext } from '../filesystem-handler-context'
import { guardWslUncPathAccess } from '../../../wsl/filesystem/wsl-unc-access-gate'

export function registerSymlinkReadHandlers(
  { store }: FilesystemHandlerContext,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  // Why the root: these only lstat or realpath a path lexically below it, never list or read.
  const belowAuthorizedRoot = <T>(rootPath: string, probe: () => Promise<T>): Promise<T> =>
    guardWslUncPathAccess(rootPath, () => resolveDesktopAuthorizedPath(rootPath, store).then(probe))

  ipc.handle(
    'fs:findSymlinkBelowRoot',
    (
      _event,
      args: { rootPath: string; path: string; which: 'first' | 'deepest' }
    ): Promise<string | null> =>
      belowAuthorizedRoot(args.rootPath, () =>
        findSymlinkBelowRoot(args.rootPath, args.path, args.which === 'first' ? 'first' : 'deepest')
      )
  )

  // Why a batch per root: tab restore checks every open tab, and authorizing the root rebuilds the allowed roots each time.
  ipc.handle(
    'fs:resolveSymlinkedFiles',
    (_event, args: { rootPath: string; filePaths: string[] }): Promise<(string | null)[]> =>
      // Why check the shape: an outside answer names a path beyond the root, so a malformed batch must not reach the probe.
      typeof args?.rootPath !== 'string' || !Array.isArray(args.filePaths)
        ? Promise.reject(new Error('Invalid symlinked file batch'))
        : belowAuthorizedRoot(args.rootPath, () =>
            resolveSymlinkedFilesBelowRoot(args.rootPath, args.filePaths)
          )
  )
}
