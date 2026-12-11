import { ipcMain } from 'electron'
import {
  getGitDiffEncodingOptions,
  type GitDiffEncodingOptions
} from '../../../../shared/git/diff/git-diff-encoding'
import type { IpcHandleRegistrar } from '../../lazy-ipc-handle-group'
import type { GitDiffResult } from '../../../../shared/git/diff/git-diff-compare-types'
import { getBranchDiff } from '../../../git/source-control/comparisons/branch-diff'
import { getCommitDiff } from '../../../git/source-control/comparisons/commit-diff'
import {
  validateFullGitObjectId,
  validateGitRelativeFilePath
} from '../../../filesystem/local-file-io/filesystem-path-containment'
import type { FilesystemHandlerContext } from '../filesystem-handler-context'
import { requireReachableGitRoute } from '../../../providers/execution-host-provider-dispatch'
import { getConnectionExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { readWorktreeGitUnlessWslStopped } from './wsl-gated-worktree-git-read'
import { gitRepoRootFor } from '../../../runtime/integrations/git/runtime-git-repo-path'

export function registerFilesystemGitDiffHandlers(
  context: FilesystemHandlerContext,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  const { store } = context
  ipc.handle(
    'git:branchDiff',
    async (
      _event,
      args: {
        worktreePath: string
        compare: {
          baseRef: string
          baseOid: string
          headOid: string
          mergeBase: string
        }
        filePath: string
        oldPath?: string
        encoding?: GitDiffEncodingOptions
        connectionId?: string
        /** Showing the diff tab or its Retry: a user act that may start a stopped WSL distro. */
        wakeWslDistro?: boolean
      }
    ): Promise<GitDiffResult> => {
      requireReachableGitRoute(getConnectionExecutionHostId(args.connectionId))
      return readWorktreeGitUnlessWslStopped(
        store,
        args.worktreePath,
        args.wakeWslDistro,
        (worktreePath, gitOptions) =>
          getBranchDiff(
            worktreePath,
            {
              mergeBase: args.compare.mergeBase,
              headOid: args.compare.headOid,
              filePath: validateGitRelativeFilePath(worktreePath, args.filePath),
              oldPath: args.oldPath
                ? validateGitRelativeFilePath(worktreePath, args.oldPath)
                : undefined
            },
            {
              ...gitOptions,
              admissionTier: 'interactive',
              ...getGitDiffEncodingOptions(
                args.encoding?.fileEncoding,
                args.encoding?.guessFileEncoding
              )
            }
          )
      )
    }
  )

  ipc.handle(
    'git:commitDiff',
    async (
      _event,
      args: {
        worktreePath: string
        /** A repository inside the worktree, as a root-relative path; absent reads the worktree. */
        repoPath?: string
        commitOid: string
        parentOid?: string | null
        filePath: string
        oldPath?: string
        encoding?: GitDiffEncodingOptions
        connectionId?: string
        /** Showing the diff tab or its Retry: a user act that may start a stopped WSL distro. */
        wakeWslDistro?: boolean
      }
    ): Promise<GitDiffResult> => {
      const commitOid = validateFullGitObjectId(args.commitOid, 'commitOid')
      const parentOid = args.parentOid ? validateFullGitObjectId(args.parentOid, 'parentOid') : null
      requireReachableGitRoute(getConnectionExecutionHostId(args.connectionId))
      return readWorktreeGitUnlessWslStopped(
        store,
        args.worktreePath,
        args.wakeWslDistro,
        async (worktreePath, gitOptions) => {
          const gitDirectory = await gitRepoRootFor(worktreePath, args.repoPath, {
            ...(gitOptions.wslDistro ? { wslDistro: gitOptions.wslDistro } : {})
          })
          return getCommitDiff(
            gitDirectory,
            {
              commitOid,
              parentOid,
              filePath: validateGitRelativeFilePath(gitDirectory, args.filePath),
              oldPath: args.oldPath
                ? validateGitRelativeFilePath(gitDirectory, args.oldPath)
                : undefined
            },
            {
              ...gitOptions,
              admissionTier: 'interactive',
              ...getGitDiffEncodingOptions(
                args.encoding?.fileEncoding,
                args.encoding?.guessFileEncoding
              )
            }
          )
        }
      )
    }
  )
}
