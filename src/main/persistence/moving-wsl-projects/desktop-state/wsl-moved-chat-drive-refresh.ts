import {
  classifyDriveLetters,
  driveLetterClassifiedAt
} from '../../../wsl/filesystem/drive-letter-kinds'
import { wslMappedDriveLetterForCheck } from '../../../wsl/filesystem/wsl-mapped-drive-last-known-read'
import { isWslMoveFenceReadable } from '../quiescence/wsl-move-scope-guard'
import { driveStillLeadsTo, wslMovedChatSource } from './wsl-moved-chat-record-lookup'

/**
 * The folder a moved chat opened through a drive letter resumes in; null for any other chat. The
 * letter stands only while Windows, asked now, still names the share it was then. Never opens the
 * drive, which could boot whichever distro it leads to. Throws when that share isn't known.
 */
export async function wslMovedChatLaunchFolder(workspaceId: string): Promise<string | null> {
  const source = wslMovedChatSource(workspaceId)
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
  const askedAt = Date.now()
  const kinds = await classifyDriveLetters([letter], undefined, 0)
  // A failed run repeats its old answer.
  const answered = (driveLetterClassifiedAt(letter) ?? 0) >= askedAt
  const share = answered ? (kinds.find((kind) => kind.letter === letter)?.share ?? null) : null
  return driveStillLeadsTo(path, sharePath, share) ? path : sharePath
}
