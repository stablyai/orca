import { ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../../lazy-ipc-handle-group'
import type { FilesystemHandlerContext } from '../filesystem-handler-context'
import type { GitDiffResult } from '../../../../shared/git/diff/git-diff-compare-types'
import {
  getGitDiffEncodingOptions,
  type GitDiffEncodingOptions
} from '../../../../shared/git/diff/git-diff-encoding'
import type {
  NestedRepositoryIndexAction,
  NestedRepositoryStatusEntry,
  NestedRepositoryStatusResult
} from '../../../../shared/git/status/nested-repository-status-types'
import { getConnectionExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { mapWithConcurrency } from '../../../../shared/concurrency/map-with-concurrency'
import { requireReachableGitRoute } from '../../../providers/execution-host-provider-dispatch'
import { getStatus } from '../../../git/source-control/status/status-read'
import { getDiff } from '../../../git/source-control/diffs/file-diff'
import { bulkStageFiles, bulkUnstageFiles } from '../../../git/source-control/mutations/staging'
import { bulkDiscardChanges } from '../../../git/source-control/mutations/discard-changes'
import { commitChanges } from '../../../git/source-control/mutations/commit-changes'
import { resolveNestedRepositoryPath } from '../../../git/source-control/nested-repository-path'
import { validateGitRelativeFilePath } from '../../../filesystem/local-file-io/filesystem-path-containment'
import { resolveRegisteredWorktreePath } from '../../worktrees/removal/registered-worktree-roots-cache'
import { getLocalGitOptionsForRegisteredWorktree } from '../../worktrees/local-worktree-runtime-options'
import { readWorktreeGitUnlessWslStopped } from './wsl-gated-worktree-git-read'
import { assertWslUncPathRunning } from '../../../wsl/filesystem/wsl-unc-access-gate'

// Mirrors the discovery scan's cap so one panel poll cannot queue unbounded Git reads.
const MAX_NESTED_REPOSITORY_READS = 200
const NESTED_REPOSITORY_STATUS_CONCURRENCY = 4
// The panel lists a few rows per repository; a huge nested tree must not fill the IPC reply.
const NESTED_REPOSITORY_STATUS_ENTRY_LIMIT = 200

export function registerFilesystemGitNestedRepositoryHandlers(
  context: FilesystemHandlerContext,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  const { store } = context

  ipc.handle(
    'git:nestedStatuses',
    async (
      _event,
      args: {
        rootPath: string
        repositoryPaths: string[]
        connectionId?: string
      }
    ): Promise<NestedRepositoryStatusResult> => {
      // Direct SSH has no local route; the panel only enables this for local worktrees anyway.
      if (args.connectionId) {
        throw new Error('Nested repository status is only available locally')
      }
      requireReachableGitRoute(getConnectionExecutionHostId(args.connectionId))
      // A poll: its UNC reads must not start a stopped WSL distro (E9).
      await assertWslUncPathRunning(args.rootPath)
      const rootPath = await resolveRegisteredWorktreePath(args.rootPath, store)
      const gitOptions = getLocalGitOptionsForRegisteredWorktree(store, args.rootPath, rootPath)
      const repositoryPaths = Array.isArray(args.repositoryPaths)
        ? args.repositoryPaths.slice(0, MAX_NESTED_REPOSITORY_READS)
        : []
      const entries = await mapWithConcurrency(
        repositoryPaths,
        NESTED_REPOSITORY_STATUS_CONCURRENCY,
        async (requestedPath): Promise<NestedRepositoryStatusEntry> => {
          try {
            const repositoryPath = resolveNestedRepositoryPath(rootPath, requestedPath)
            const status = await getStatus(repositoryPath, {
              ...gitOptions,
              admissionTier: 'background',
              includeLineStats: false,
              limit: NESTED_REPOSITORY_STATUS_ENTRY_LIMIT
            })
            return { repositoryPath: requestedPath, status }
          } catch (error) {
            return {
              repositoryPath: requestedPath,
              error: error instanceof Error ? error.message : String(error)
            }
          }
        }
      )
      return { entries }
    }
  )

  ipc.handle(
    'git:nestedDiff',
    async (
      _event,
      args: {
        rootPath: string
        repositoryPath: string
        filePath: string
        staged: boolean
        compareAgainstHead?: boolean
        encoding?: GitDiffEncodingOptions
        oldPath?: string
        connectionId?: string
        wakeWslDistro?: boolean
      }
    ): Promise<GitDiffResult> => {
      if (args.connectionId) {
        throw new Error('Nested repository diffs are only available locally')
      }
      requireReachableGitRoute(getConnectionExecutionHostId(args.connectionId))
      return readWorktreeGitUnlessWslStopped(
        store,
        args.rootPath,
        args.wakeWslDistro === true,
        (rootPath, gitOptions) => {
          const repositoryPath = resolveNestedRepositoryPath(rootPath, args.repositoryPath)
          return getDiff(
            repositoryPath,
            validateGitRelativeFilePath(repositoryPath, args.filePath),
            args.staged,
            args.compareAgainstHead,
            {
              ...gitOptions,
              admissionTier: 'interactive',
              ...getGitDiffEncodingOptions(
                args.encoding?.fileEncoding,
                args.encoding?.guessFileEncoding
              ),
              ...(args.oldPath
                ? { oldPath: validateGitRelativeFilePath(repositoryPath, args.oldPath) }
                : {})
            }
          )
        }
      )
    }
  )

  ipc.handle(
    'git:nestedIndex',
    async (
      _event,
      args: {
        rootPath: string
        repositoryPath: string
        filePaths: string[]
        action: NestedRepositoryIndexAction
        connectionId?: string
      }
    ): Promise<void> => {
      if (args.connectionId) {
        throw new Error('Nested repository changes are only available locally')
      }
      requireReachableGitRoute(getConnectionExecutionHostId(args.connectionId))
      const rootPath = await resolveRegisteredWorktreePath(args.rootPath, store)
      const repositoryPath = resolveNestedRepositoryPath(rootPath, args.repositoryPath)
      const filePaths = Array.isArray(args.filePaths)
        ? args.filePaths.map((p) => validateGitRelativeFilePath(repositoryPath, p))
        : []
      if (filePaths.length === 0) {
        return
      }
      const gitOptions = getLocalGitOptionsForRegisteredWorktree(store, args.rootPath, rootPath)
      const options = { ...gitOptions, admissionTier: 'interactive' as const }
      switch (args.action) {
        case 'stage':
          await bulkStageFiles(repositoryPath, filePaths, options)
          return
        case 'unstage':
          await bulkUnstageFiles(repositoryPath, filePaths, options)
          return
        case 'discard':
          await bulkDiscardChanges(repositoryPath, filePaths, options)
      }
    }
  )

  ipc.handle(
    'git:nestedCommit',
    async (
      _event,
      args: { rootPath: string; repositoryPath: string; message: string; connectionId?: string }
    ): Promise<{ success: boolean; error?: string }> => {
      if (typeof args.message !== 'string' || args.message.trim().length === 0) {
        throw new Error('Commit message is required')
      }
      if (args.connectionId) {
        throw new Error('Nested repository commits are only available locally')
      }
      requireReachableGitRoute(getConnectionExecutionHostId(args.connectionId))
      const rootPath = await resolveRegisteredWorktreePath(args.rootPath, store)
      const repositoryPath = resolveNestedRepositoryPath(rootPath, args.repositoryPath)
      return commitChanges(repositoryPath, args.message, {
        ...getLocalGitOptionsForRegisteredWorktree(store, args.rootPath, rootPath),
        admissionTier: 'interactive'
      })
    }
  )
}
