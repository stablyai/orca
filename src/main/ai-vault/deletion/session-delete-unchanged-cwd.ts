import { realpath } from 'node:fs/promises'
import { normalizeRuntimePathForComparison } from '../../../shared/file-access/cross-platform-path'
import type { WslMappedDriveAnswer } from '../../wsl/filesystem/wsl-mapped-drive-last-known'
import { isSafeCleanupPath } from '../../workspaces/cleanup/chat-history/folder-presence'
import { isInGoneFolder } from '../../workspaces/cleanup/chat-history/gone-folder-identity'
import type { DeleteSessionIfUnchangedTarget } from './session-delete-if-unchanged'

const isPathInFolder = (cwd: string, folder: string): boolean => {
  const c = normalizeRuntimePathForComparison(cwd)
  const f = normalizeRuntimePathForComparison(folder)
  return c === f || c.startsWith(`${f}/`)
}

export async function cwdMatchesTarget(
  cwd: string | null | undefined,
  target: DeleteSessionIfUnchangedTarget,
  answers: WslMappedDriveAnswer[] | undefined
): Promise<boolean> {
  if (!cwd || !isSafeCleanupPath(cwd, answers)) return false
  if (!target.expectedFolderPath) return isInGoneFolder(cwd, target.folderKey, answers)
  if (!isSafeCleanupPath(target.expectedFolderPath, answers)) return false
  if (isPathInFolder(cwd, target.expectedFolderPath)) return true
  const [realCwd, realFolder] = await Promise.all([
    realpath(cwd).catch(() => null),
    realpath(target.expectedFolderPath).catch(() => null)
  ])
  return Boolean(
    realCwd &&
    realFolder &&
    isSafeCleanupPath(realCwd, answers) &&
    isSafeCleanupPath(realFolder, answers) &&
    isPathInFolder(realCwd, realFolder)
  )
}
