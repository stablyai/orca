import { useCallback, useMemo } from 'react'
import { toast } from 'sonner'
import { joinPath } from '@/lib/path'
import { useActiveWorktree } from '@/store/workspaces/selection/use-selected-worktree'
import { useRepoById } from '@/store/repos/use-repository-catalog'
import { translate } from '@/i18n/i18n'
import { runtimePathExists } from '@/runtime/files/metadata/runtime-file-metadata-client'
import { readRuntimeDirectory } from '@/runtime/files/reads/runtime-directory-read'
import { readRuntimeFileContent } from '@/runtime/files/reads/runtime-file-read-client'
import { writeRuntimeFile } from '@/runtime/files/mutations/runtime-file-mutation-client'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import { isFolderRepo } from '../../../../../../shared/repository/repo-kind'
import { getDiskBaselineSignature } from '../../../../../../shared/file-write/disk-baseline-signature'
import { refreshWorktreeCopyStatus } from '../../source-control/branches/workspace-branch-switch-status'
import { captureFileExplorerOperationGuard } from '../navigation/file-explorer-operation-owner'
import type { TreeNode } from '../tree/file-explorer-types'
import {
  appendIgnorePatterns,
  findIgnoreGitRoot,
  ignoreFileGitRoots,
  type IgnoreFileEntry
} from './file-explorer-ignore-file'

type UseFileAddToIgnoreParams = {
  activeWorktreeId: string | null
  worktreePath: string | null
  refreshDir: (dirPath: string) => Promise<void>
}

/** The active workspace's Git checkouts, and the one whose status it shows (null for a folder project). */
export function useIgnoreFileGitRoots(): { gitRoots: string[]; worktreeGitRoot: string | null } {
  const worktree = useActiveWorktree()
  const repo = useRepoById(worktree?.repoId ?? null)
  return useMemo(
    () => ({
      gitRoots: ignoreFileGitRoots(worktree, repo),
      worktreeGitRoot: worktree && repo && !isFolderRepo(repo) ? worktree.path : null
    }),
    [worktree, repo]
  )
}

/** Root ignore file → the patterns to append there. */
function groupPatterns(
  nodes: TreeNode[],
  entry: IgnoreFileEntry,
  worktreePath: string,
  gitRoots: readonly string[]
): Map<string, string[]> {
  const groups = new Map<string, string[]>()
  for (const node of nodes) {
    const target = entry.gitCheckout
      ? findIgnoreGitRoot(node.path, gitRoots)
      : { root: worktreePath, relativePath: node.relativePath }
    const pattern = target
      ? entry.pattern({ relativePath: target.relativePath, isDirectory: node.isDirectory })
      : null
    if (target && pattern) {
      groups.set(target.root, [...(groups.get(target.root) ?? []), pattern])
    }
  }
  return groups
}

/** Appends each node's pattern to the entry's root ignore file, creating the file when missing. */
export function useFileAddToIgnore({
  activeWorktreeId,
  worktreePath,
  refreshDir
}: UseFileAddToIgnoreParams): (nodes: TreeNode[], entry: IgnoreFileEntry) => void {
  const { gitRoots, worktreeGitRoot } = useIgnoreFileGitRoots()
  return useCallback(
    (nodes: TreeNode[], entry: IgnoreFileEntry) => {
      if (!activeWorktreeId || !worktreePath) {
        return
      }
      const groups = groupPatterns(nodes, entry, worktreePath, gitRoots)
      if (groups.size === 0) {
        return
      }
      const run = async (): Promise<void> => {
        try {
          const { route, assertCurrent } = captureFileExplorerOperationGuard(
            activeWorktreeId,
            nodes[0].operationOwner
          )
          const context = { ...route, worktreeId: activeWorktreeId, worktreePath }
          let addedAny = false
          let failed = false
          for (const [root, patterns] of groups) {
            const ignoreFilePath = joinPath(root, entry.fileName)
            const exists = await runtimePathExists(context, ignoreFilePath)
            const entries = exists ? await readRuntimeDirectory(context, root) : []
            // Why: a case-insensitive disk resolves `.gitignore` to an existing `.GITIGNORE`.
            const listed =
              entries.find((dirEntry) => dirEntry.name === entry.fileName) ??
              entries.find((dirEntry) => dirEntry.name.toLowerCase() === entry.fileName)
            // Why: writing through a link would change whatever file it points to.
            if (listed?.isSymlink) {
              toast.error(
                translate(
                  'fileExplorer.addToIgnore.isSymlink',
                  '{{file}} is a symbolic link. Edit the file it points to instead.',
                  { file: entry.fileName }
                )
              )
              failed = true
              continue
            }
            const current = exists
              ? (
                  await readRuntimeFileContent({
                    target: route.target,
                    filePath: ignoreFilePath,
                    worktreeId: activeWorktreeId,
                    connectionId: route.connectionId
                  })
                ).content
              : ''
            const { content, added } = appendIgnorePatterns(current, patterns)
            if (added.length === 0) {
              continue
            }
            assertCurrent()
            // Why: an edit or another add that lands after the read must not be overwritten.
            const result = await writeRuntimeFile(context, ignoreFilePath, content, undefined, {
              expectedSignature: getDiskBaselineSignature(current),
              allowMissing: !exists
            })
            if (!result.ok) {
              toast.error(
                translate(
                  'fileExplorer.addToIgnore.changedOnDisk',
                  '{{file}} changed while updating. Try again.',
                  { file: entry.fileName }
                )
              )
              failed = true
              continue
            }
            addedAny = true
            if (!exists) {
              await refreshDir(root)
            }
            if (entry.gitCheckout && root === worktreeGitRoot) {
              refreshWorktreeCopyStatus(activeWorktreeId, LOCAL_EXECUTION_HOST_ID, root)
            }
          }
          if (!addedAny && !failed) {
            toast.info(
              translate('fileExplorer.addToIgnore.alreadyPresent', 'Already in {{file}}', {
                file: entry.fileName
              })
            )
          }
        } catch (err) {
          toast.error(
            err instanceof Error
              ? err.message
              : translate('fileExplorer.addToIgnore.failed', 'Could not update {{file}}', {
                  file: entry.fileName
                })
          )
        }
      }
      void run()
    },
    [activeWorktreeId, worktreePath, gitRoots, worktreeGitRoot, refreshDir]
  )
}
