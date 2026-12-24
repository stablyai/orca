import {
  classifyDriveLetters,
  driveLetterShareThisSession
} from '../../../wsl/filesystem/drive-letter-kinds'
import { wslMappedDriveLetterForCheck } from '../../../wsl/filesystem/wsl-mapped-drive-last-known-read'
import { isWslMoveFenceReadable } from '../quiescence/wsl-move-scope-guard'
import {
  driveStillLeadsTo,
  rowlessWslMovedProjectForWorkspace,
  wslMovedChatSource,
  type WslMovedChatRowStore
} from './wsl-moved-chat-record-lookup'

/**
 * The folder (the `pinned` one, if any) a moved chat opened through a drive letter resumes in; null
 * for any other chat. The letter stands only while Windows, asked now, still names the share it was
 * then. Never opens the drive, which could boot whichever distro it leads to. Throws when that
 * share isn't known.
 */
export async function wslMovedChatLaunchFolder(
  workspaceId: string,
  pinned?: string
): Promise<string | null> {
  const source = wslMovedChatSource(workspaceId, pinned)
  if (!source) {
    return null
  }
  const { path, sharePath, drives } = source
  if (!path || !sharePath || path === sharePath) {
    const unknowable = path
      ? !isWslMoveFenceReadable() && wslMappedDriveLetterForCheck(path) !== null
      : drives.length > 0
    if (unknowable) {
      throw new Error(`cannot tell which WSL distro this moved chat ran in: ${workspaceId}`)
    }
    return null
  }
  const letter = path[0].toUpperCase()
  await classifyDriveLetters([letter], undefined, 0)
  return driveStillLeadsTo(path, sharePath, driveLetterShareThisSession(letter)) ? path : sharePath
}

/** `folder`, pinned by a chat of this workspace, or its place on the recorded share by the same rule. */
export function wslMovedChatPinnedFolder(workspaceId: string, folder: string): string {
  const sharePath = wslMovedChatSource(workspaceId, folder)?.sharePath
  if (!sharePath || sharePath === folder) {
    return folder
  }
  return driveStillLeadsTo(folder, sharePath, driveLetterShareThisSession(folder[0]))
    ? folder
    : sharePath
}

/**
 * The folder a moved project's chat continues in, where its row can't say: the row is gone, or the
 * drive letter it names leads elsewhere, or this session has no answer for it (a saved one is no
 * proof). Null for any other workspace.
 */
export function wslMovedChatFolder(
  store: WslMovedChatRowStore | null | undefined,
  workspaceId: string
): string | null {
  const rowless = rowlessWslMovedProjectForWorkspace(store, workspaceId)
  const source = wslMovedChatSource(workspaceId)
  if (!source?.path || !source.sharePath) {
    return rowless?.kind === 'folder' ? rowless.path : null
  }
  const { path, sharePath } = source
  if (path === sharePath) {
    return rowless ? path : null
  }
  const now = driveLetterShareThisSession(path[0])
  return driveStillLeadsTo(path, sharePath, now) ? rowless && path : sharePath
}
