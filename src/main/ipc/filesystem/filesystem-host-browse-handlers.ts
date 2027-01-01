import { ipcMain } from 'electron'
import { isAbsolute } from 'node:path'
import { relativePathInsideRoot } from '#shared/file-access/cross-platform-path'
import type {
  HostBrowseEntryResolution,
  HostDirectoryListing
} from '#shared/file-listing/host-directory-browse'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { realpath, stat } from '../../filesystem/asar-transparent-fs'
import { isDescendantOrEqual } from '../../filesystem/local-file-io/filesystem-path-containment'
import { RuntimeServerEnvironmentCommands } from '../../runtime/files/server-browse/runtime-server-environment-commands'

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
  const realRoot = workspaceRoot ? await realpath(workspaceRoot).catch(() => null) : null
  return {
    kind: target.isDirectory() ? 'directory' : target.isFile() ? 'file' : 'unsupported',
    realPath,
    workspaceRelativePath:
      realRoot && isDescendantOrEqual(realPath, realRoot)
        ? relativePathInsideRoot(realRoot, realPath)
        : null
  }
}

export function registerFilesystemHostBrowseHandlers(ipc: IpcHandleRegistrar = ipcMain): void {
  const commands = new RuntimeServerEnvironmentCommands()
  // Names only, and no path grant: browsing outside the workspace opens nothing to the other handlers.
  ipc.handle(
    'fs:browseHostDir',
    (_event, args: { dirPath: string }): Promise<HostDirectoryListing> =>
      commands.browseDirectory(args.dirPath)
  )
  ipc.handle(
    'fs:resolveHostBrowseEntry',
    (_event, args: { targetPath: string; workspaceRoot?: string }) =>
      resolveHostBrowseEntry(args.targetPath, args.workspaceRoot)
  )
}
