import type { WslMappedDriveAnswer } from '../../wsl/filesystem/wsl-mapped-drive-last-known'
import { isSafeCleanupPath } from '../../workspaces/cleanup/chat-history/folder-presence'
import { isInGoneFolder } from '../../workspaces/cleanup/chat-history/gone-folder-identity'
import { isCwdInsideExistingFolder } from '../../workspaces/cleanup/chat-history/deleted-workspace-tombstones'
import type { DeleteSessionIfUnchangedTarget } from './session-delete-if-unchanged'

export async function cwdMatchesTarget(
  cwd: string | null | undefined,
  target: DeleteSessionIfUnchangedTarget,
  answers: WslMappedDriveAnswer[] | undefined
): Promise<boolean> {
  if (!cwd || !isSafeCleanupPath(cwd, answers)) {
    return false
  }
  return target.expectedFolderPath
    ? isCwdInsideExistingFolder(cwd, target.expectedFolderPath, undefined, answers ?? [])
    : isInGoneFolder(cwd, target.folderKey, answers)
}
