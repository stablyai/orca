import type { IpcHandleRegistrar } from '../../lazy-ipc-handle-group'
import {
  canWatchLinkedFolder,
  findSymlinkBelowRoot,
  resolveSymlinkedFilesBelowRoot
} from '../../../filesystem/local-file-io/filesystem-symlink-ancestor'
import { resolveDesktopAuthorizedPath } from '../../../filesystem/access/local-file-access-resolution'
import type { FilesystemHandlerContext } from '../filesystem-handler-context'
import { guardWslUncPathAccess } from '../../../wsl/filesystem/wsl-unc-access-gate'

export function registerSymlinkReadHandlers(
  { store }: FilesystemHandlerContext,
  ipc: IpcHandleRegistrar
): void {
  // Why the root: these return no names or content of a path lexically below it, only links and whether a folder is small.
  const belowAuthorizedRoot = <T>(rootPath: string, probe: () => Promise<T>): Promise<T> =>
    guardWslUncPathAccess(rootPath, () => resolveDesktopAuthorizedPath(rootPath, store).then(probe))

  ipc.handle(
    'fs:canWatchLinkedFolder',
    (
      _event,
      args: { rootPath: string; path: string; onlyIfRepointed?: boolean }
    ): Promise<boolean> =>
      belowAuthorizedRoot(args.rootPath, () =>
        canWatchLinkedFolder(args.rootPath, args.path, args.onlyIfRepointed === true)
      )
  )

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
      belowAuthorizedRoot(args.rootPath, () =>
        resolveSymlinkedFilesBelowRoot(args.rootPath, args.filePaths)
      )
  )
}
