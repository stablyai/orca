import { ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { realpath, stat } from '../../filesystem/asar-transparent-fs'
import { isAbsolute } from 'node:path'
import { relativePathInsideRoot } from '../../../shared/file-access/cross-platform-path'
import type {
  HostBrowseEntryResolution,
  HostDirectoryListing
} from '../../../shared/file-listing/host-directory-browse'
import { browseServerDirectory } from '../../runtime/files/server-browse/runtime-server-environment-commands'

async function canonicalRelativePath(
  realPath: string,
  workspaceRoot: string | undefined,
  canonicalize: (path: string) => Promise<string>
): Promise<string | null> {
  if (!workspaceRoot) {
    return null
  }
  try {
    return relativePathInsideRoot(await canonicalize(workspaceRoot), realPath)
  } catch {
    return null
  }
}

export async function resolveHostBrowseEntry(
  targetPath: string,
  workspaceRoot?: string
): Promise<HostBrowseEntryResolution> {
  if (targetPath.includes('\0')) {
    throw new Error('Path cannot contain null bytes')
  }
  if (!isAbsolute(targetPath)) {
    throw new Error('Host browse path must be absolute')
  }
  const realPath = await realpath(targetPath)
  const target = await stat(realPath)
  const workspaceRelativePath = await canonicalRelativePath(realPath, workspaceRoot, realpath)
  if (target.isDirectory()) {
    return { kind: 'directory', realPath, workspaceRelativePath }
  }
  if (!target.isFile()) {
    return { kind: 'unsupported', realPath, workspaceRelativePath }
  }
  return { kind: 'file', realPath, workspaceRelativePath }
}

export function registerFilesystemHostBrowseHandlers(ipc: IpcHandleRegistrar = ipcMain): void {
  // Why: names-only listing never touches the external-path allowlist, so browsing
  // outside the workspace grants nothing to later read/write/delete handlers.
  ipc.handle(
    'fs:browseHostDir',
    (_event, args: { dirPath: string }): Promise<HostDirectoryListing> =>
      browseServerDirectory(args.dirPath)
  )
  ipc.handle(
    'fs:resolveHostBrowseEntry',
    (
      _event,
      args: { targetPath: string; workspaceRoot?: string }
    ): Promise<HostBrowseEntryResolution> =>
      resolveHostBrowseEntry(args.targetPath, args.workspaceRoot)
  )
}
