import { toWindowsWslUncPath } from '../../../shared/file-access/wsl-paths'
import { resolveContainedHostTarget } from './git-checkpoint-path-containment'
import type { BackupDirectoryCheck } from './git-checkpoint-directory'
import { RawWorkspaceBackup, type ApprovedDirectorySnapshot } from './git-checkpoint-raw-backup'

/**
 * For no-backup restores with colliding directories, atomically move-and-verify each approved
 * directory before running `fn` so late ignored/LFS files cannot be deleted by `git restore`.
 */
export async function runWithTempApprovedDirBackup<T>(
  input: {
    hasBackup: boolean
    verifyDirectory?: BackupDirectoryCheck
    topLevel: string
    relPaths: readonly string[]
    approvedDirs: ReadonlyMap<string, ApprovedDirectorySnapshot>
    wslDistro: string | undefined
    backupParent: string
    commitOid: string
    token: string
  },
  fn: () => Promise<T>
): Promise<T> {
  if (input.hasBackup || input.approvedDirs.size === 0) {
    return fn()
  }
  const parent =
    input.wslDistro && process.platform === 'win32'
      ? toWindowsWslUncPath('/tmp', input.wslDistro)
      : input.backupParent
  const tempBackup = await RawWorkspaceBackup.create(
    parent,
    `dir-${input.token.slice(0, 8)}`,
    input.verifyDirectory
  )
  try {
    for (const relPath of input.relPaths) {
      const resolved = resolveContainedHostTarget(input.topLevel, relPath, input.wslDistro)
      if (resolved && input.approvedDirs.has(resolved.hostPath)) {
        await tempBackup.capturePath(
          input.topLevel,
          relPath,
          input.wslDistro,
          undefined,
          input.commitOid,
          false,
          input.approvedDirs
        )
      }
    }
    const result = await fn()
    await tempBackup.cleanup()
    return result
  } catch (error) {
    const outcome = await tempBackup.rollback()
    if (outcome.failed === 0) {
      await tempBackup.cleanup()
    }
    throw error
  }
}
