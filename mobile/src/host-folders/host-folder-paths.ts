import {
  getRuntimePathBasename,
  relativePathInsideRoot
} from '../../../src/shared/file-access/cross-platform-path'
import {
  joinHostBrowsePath,
  parentHostBrowsePath
} from '../../../src/shared/file-access/host-browse-paths'
import type { HostDirectory } from './host-directory-read'

export function hostChildPath(directory: HostDirectory, name: string): string {
  return joinHostBrowsePath(directory.resolvedPath, name, directory.pathFlavor)
}

/** The folder's own name; on POSIX a backslash is part of a name, not a separator. */
export function hostFolderName(directory: HostDirectory): string {
  if (directory.pathFlavor === 'posix') {
    return directory.resolvedPath.replace(/\/+$/, '').split('/').pop() || directory.resolvedPath
  }
  return getRuntimePathBasename(directory.resolvedPath) || directory.resolvedPath
}

/** A Windows host's `/` is its drive list, not a folder: nothing there can be picked. */
export function isHostDriveList(directory: HostDirectory): boolean {
  return directory.pathFlavor === 'win32' && directory.resolvedPath === '/'
}

/** The folder above, or null at a root; a Windows drive root's parent is the drive list. */
export function hostParentPath(directory: HostDirectory): string | null {
  if (directory.resolvedPath === '/') {
    return null
  }
  const parent = parentHostBrowsePath(directory.resolvedPath, directory.pathFlavor)
  return parent === directory.resolvedPath ? null : parent
}

/** "/Users/k/code" as "~/code"; `~` only for the host's own home, spelled with the host's separator. */
export function hostHomeRelativePath(path: string, home: string | null): string {
  if (!home) {
    return path
  }
  const inside = relativePathInsideRoot(home, path)
  if (inside === null) {
    return path
  }
  if (inside === '') {
    return '~'
  }
  // A POSIX name may hold a literal backslash: only a Windows path has its separators respelled.
  if (path.startsWith('/')) {
    return `~/${inside}`
  }
  return `~\\${inside.split(/[\\/]/).join('\\')}`
}
