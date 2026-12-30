import {
  isWindowsAbsolutePathLike,
  rebasePathInsideRoot
} from '../../../../../../shared/file-access/cross-platform-path'
import {
  windowsDrivePathToLinux,
  wslUncPathToLinux
} from '../../../../../../shared/file-access/wsl-paths'
import { toWindowsHostDrivePath } from '../../../../../../shared/file-links/file-uri-path'

/** Where a chat ran on this computer before its project moved to the distro's host. */
export type WslMovedChatFolder = {
  projectName: string
  distro: string
  oldRoot: string
  /** The host lists a workspace of the project. */
  isProjectListed: boolean
  /** The host's own lists are in and hold no copy of the project. */
  isProjectDeleted: boolean
  /** The same folder on the host; null when its place is unknown. */
  hostRoot: string | null
}

/** While the folder's place is unknown, only a full Linux path names a file on the host. */
export function isWslMovedChatPathKnown(
  absolutePath: string,
  folder: WslMovedChatFolder | undefined
): boolean {
  return folder?.hostRoot !== null || /^\/(?!\/)/.test(absolutePath)
}

/** Path text from the chat as the host reads it; a `:line` suffix and other texts stay as they are. */
export function wslMovedChatPathText(pathText: string, folder: WslMovedChatFolder): string {
  const { distro, oldRoot, hostRoot } = folder
  const text = toWindowsHostDrivePath(pathText, oldRoot, oldRoot)
  if (!isWindowsAbsolutePathLike(text)) {
    return text.startsWith('/') ? text : text.replace(/\\/g, '/')
  }
  const linuxPath = wslUncPathToLinux(text, distro)
  if (linuxPath !== null) {
    return linuxPath
  }
  // A mapped drive's letter names the project only on this computer.
  const inProject = hostRoot === null ? null : rebasePathInsideRoot(text, oldRoot, hostRoot)
  return inProject ?? windowsDrivePathToLinux(text) ?? text
}
