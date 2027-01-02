import { ipcMain } from 'electron'
import { isAbsolute, parse, win32 } from 'node:path'
import { relativePathInsideRoot } from '#shared/file-access/cross-platform-path'
import { isUncBrowsePath } from '#shared/file-access/host-browse-paths'
import type {
  HostBrowseEntryResolution,
  HostDirectoryListing
} from '#shared/file-listing/host-directory-browse'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { realpath, stat } from '../../filesystem/asar-transparent-fs'
import { isDescendantOrEqualAsync } from '../../filesystem/local-file-io/filesystem-path-containment'
import { RuntimeServerEnvironmentCommands } from '../../runtime/files/server-browse/runtime-server-environment-commands'

/** A file on a drive mapped to a share keeps its letter; any other way to a share takes the share's name, which needs approval. */
export function withMappedDriveLetter(realPath: string, drive: string, realDrive: string): string {
  const inDrive = isUncBrowsePath(realDrive) ? relativePathInsideRoot(realDrive, realPath) : null
  return inDrive === null ? realPath : win32.join(drive, inDrive)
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
  const { root } = parse(targetPath)
  const isLetteredShare = isUncBrowsePath(realPath) && !isUncBrowsePath(targetPath)
  const realRoot = workspaceRoot ? await realpath(workspaceRoot).catch(() => null) : null
  // Both are spelled as on disk, so another case past the drive is another folder, which Windows allows.
  const driveEnd = parse(realRoot ?? '').root.length
  const isSameCase = realPath.slice(driveEnd).startsWith((realRoot ?? '').slice(driveEnd))
  return {
    kind: target.isDirectory() ? 'directory' : target.isFile() ? 'file' : 'unsupported',
    realPath: isLetteredShare
      ? withMappedDriveLetter(realPath, root, await realpath(root))
      : realPath,
    workspaceRelativePath:
      realRoot && isSameCase && (await isDescendantOrEqualAsync(realPath, realRoot))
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
