import { lstat, realpath } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import type { Dirent } from 'node:fs'
import { openDirectory } from '../../../shared/open-directory'
import { isPathInsideOrEqual } from '../../../shared/file-access/cross-platform-path'
import { scanWorkspaceSpaceEntryTree } from '../../../shared/workspace-disk-space/workspace-space-entry-traversal'
import { getStatus } from '../../git/source-control/status/status-read'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { withWorkspaceCleanupTimeout } from '../../ipc/workspace-cleanup/workspace-cleanup-scan-primitives'
import type { WorktreeAtRiskLocalFiles } from '../../../shared/worktree/removal/at-risk-local-files'
import type { WorkspaceCleanupKeepWhen } from '../../../shared/workspace-cleanup/workspace-cleanup-policy'
import { readWorkspaceCleanupFilesystemActivity } from '../../ipc/workspace-cleanup/workspace-cleanup-activity'

/** Directory timestamps alone miss an external edit to an existing tracked file. */
export async function readWorkspaceCleanupLocalFileActivity(
  worktreePath: string,
  ignoredFiles: WorktreeAtRiskLocalFiles | null | undefined,
  parentSignal?: AbortSignal,
  keepWhen: WorkspaceCleanupKeepWhen = 'any-local-files'
): Promise<number | null> {
  if (
    keepWhen === 'any-local-files' &&
    (!ignoredFiles?.complete ||
      (ignoredFiles.count > 0 && (ignoredFiles.paths?.length ?? 0) < ignoredFiles.count))
  ) {
    return null
  }
  try {
    return await withWorkspaceCleanupTimeout(
      async (signal) => {
        const root = await realpath(worktreePath)
        const status = await getStatus(root, { includeLineStats: false, signal })
        if (
          status.readError !== undefined ||
          status.upstreamStatus === undefined ||
          status.didHitLimit ||
          status.entries.some((entry) => entry.submodule || entry.submoduleRoot)
        ) {
          return null
        }
        // Commits leave status, but this checkout's HEAD/reflog still records their activity.
        let newest = await readWorkspaceCleanupFilesystemActivity(root, undefined, undefined, true)
        let visited = 0
        const check = (): void => {
          signal.throwIfAborted()
          if (++visited > 2_000) {
            throw new Error('Local file activity exceeded its scan limit.')
          }
        }
        const observe = async (path: string) => {
          check()
          if (basename(path).toLowerCase() === '.git') {
            throw new Error('Nested Git metadata must be reviewed separately.')
          }
          const parent = path === root ? root : await realpath(dirname(path))
          if (!isPathInsideOrEqual(root, parent)) {
            throw new Error('Local file activity escaped its checkout.')
          }
          const info = await lstat(path)
          newest = Math.max(newest, info.mtimeMs, info.ctimeMs)
          return info
        }
        const paths = new Set([
          ...status.entries.map((entry) => entry.path),
          ...(keepWhen === 'any-local-files' ? (ignoredFiles?.paths ?? []) : [])
        ])
        for (const relativePath of paths) {
          if (isAbsolute(relativePath)) {
            return null
          }
          const path = resolve(root, relativePath)
          if (path === root || !isPathInsideOrEqual(root, path)) {
            return null
          }
          try {
            const scanned = await scanWorkspaceSpaceEntryTree<Dirent>({
              rootPath: path,
              rootName: relativePath,
              concurrency: 2,
              signal,
              entryName: (entry) => entry.name,
              joinPath: join,
              readDirectory: openDirectory,
              checkCancelled: () => signal.throwIfAborted(),
              createCancellationError: () => new Error('Local activity scan cancelled.'),
              isCancellationError: () => true,
              limits: { maxEntries: 2_000, maxRetainedBytes: 4 * 1024 * 1024 },
              classifyEntry: async (entryPath) => {
                const info = await observe(entryPath)
                return {
                  kind: info.isSymbolicLink()
                    ? 'symlink'
                    : info.isDirectory()
                      ? 'directory'
                      : 'file',
                  sizeBytes: 0
                }
              }
            })
            if (scanned.skippedEntryCount > 0) {
              return null
            }
          } catch (error) {
            if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
              throw error
            }
            // A deletion changes its parent directory; keep walking up if that was deleted too.
            let parent = dirname(path)
            for (;;) {
              try {
                await observe(parent)
                break
              } catch (cause) {
                if (
                  parent === root ||
                  !(cause instanceof Error && 'code' in cause && cause.code === 'ENOENT')
                ) {
                  throw cause
                }
                parent = dirname(parent)
              }
            }
          }
        }
        if (status.entries.some((entry) => entry.area === 'staged')) {
          const index = await gitExecFileAsync(['rev-parse', '--git-path', 'index'], {
            cwd: root,
            signal
          })
          const info = await lstat(resolve(root, index.stdout.trim()))
          newest = Math.max(newest, info.mtimeMs, info.ctimeMs)
        }
        return newest
      },
      8_000,
      'Could not verify local file activity.',
      parentSignal
    )
  } catch {
    parentSignal?.throwIfAborted()
    return null
  }
}
