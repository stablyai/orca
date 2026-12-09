import { lstat } from 'node:fs/promises'
import { basename, dirname } from 'node:path'
import {
  sameTemporaryArchiveFiles,
  scanTemporaryArchiveFiles
} from './native-chat-temporary-archive-files'
import type { TemporaryCheckoutSnapshot } from './native-chat-temporary-checkout-inspection'

export type TemporaryArchiveRef = { name: string; oid: string; symbolic: string }

export async function disposeArchivedTemporaryWorktree(
  path: string,
  snapshot: TemporaryCheckoutSnapshot,
  signal?: AbortSignal
): Promise<void> {
  const administrativeFiles = snapshot.administrativeFiles
  if (!administrativeFiles) {
    return
  }
  const { buildWorktreeAdminOptions, stageAndDisposeLinkedWorktreeAdminDir } =
    await import('../../git/worktrees/removal/missing-worktree-registration-removal')
  const { adminOptions } = buildWorktreeAdminOptions(snapshot.commonDirectory, { signal })
  const unchanged = async (directory: string): Promise<void> => {
    if (
      !sameTemporaryArchiveFiles(
        administrativeFiles,
        await scanTemporaryArchiveFiles(directory, () => signal?.aborted === true)
      )
    ) {
      throw new Error('Worktree administration changed after archival')
    }
  }
  const assertPathMissing = async (): Promise<void> => {
    const present = await lstat(path).then(
      () => true,
      (error: unknown) => {
        if (
          error instanceof Error &&
          'code' in error &&
          (error.code === 'ENOENT' || error.code === 'ENOTDIR')
        ) {
          return false
        }
        throw error
      }
    )
    if (present) {
      throw new Error('Worktree path reappeared after archival')
    }
  }
  await stageAndDisposeLinkedWorktreeAdminDir({
    repoPath:
      basename(snapshot.commonDirectory) === '.git'
        ? dirname(snapshot.commonDirectory)
        : snapshot.commonDirectory,
    worktreePath: path,
    adminDir: snapshot.gitDirectory,
    adminOptions,
    options: { signal },
    force: false,
    verifyBeforeStage: async () => {
      await assertPathMissing()
      await unchanged(snapshot.gitDirectory)
    },
    verifyAfterStage: assertPathMissing,
    beforeDisposeStaged: unchanged
  })
}
