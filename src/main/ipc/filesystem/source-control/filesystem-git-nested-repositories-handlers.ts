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
import { CONFLICT_RESOLUTIONS } from '../../../../shared/source-control/listing/source-control-entry-actions'
import type { ConflictResolution } from '../../../../shared/source-control/listing/source-control-entry-actions'
import { getConnectionExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { mapWithConcurrency } from '../../../../shared/concurrency/map-with-concurrency'
import { requireReachableGitRoute } from '../../../providers/execution-host-provider-dispatch'
import { getStatus } from '../../../git/source-control/status/status-read'
import { getDiff } from '../../../git/source-control/diffs/file-diff'
import {
  bulkStageFiles,
  bulkUnstageFiles,
  resolveConflict,
  stageWorktreeChanges
} from '../../../git/source-control/mutations/staging'
import { parseGitStageWorktreeScope } from '../../../../shared/git/paths/git-stage-worktree-scope'
import { bulkDiscardChanges } from '../../../git/source-control/mutations/discard-changes'
import { commitChanges } from '../../../git/source-control/mutations/commit-changes'
import { gitPush } from '../../../git/remotes/remote'
import {
  canonicalNestedRepositoryRoot,
  resolveNestedRepositoryPath,
  resolveNestedRepositoryPathFromCanonicalRoot
} from '../../../git/source-control/nested-repository-path'
import { validateGitRelativeFilePathAsync } from '../../../filesystem/local-file-io/filesystem-path-containment'
import { resolveRegisteredWorktreePath } from '../../worktrees/removal/registered-worktree-roots-cache'
import { getLocalGitOptionsForRegisteredWorktree } from '../../worktrees/local-worktree-runtime-options'
import { readWorktreeGitUnlessWslStopped } from './wsl-gated-worktree-git-read'
import { assertWslUncPathRunning } from '../../../wsl/filesystem/wsl-unc-access-gate'

// Mirrors the discovery scan's cap so one panel poll cannot queue unbounded Git reads.
const MAX_NESTED_REPOSITORY_READS = 200
const NESTED_REPOSITORY_STATUS_CONCURRENCY = 4
// The panel lists a few rows per repository; a huge nested tree must not fill the IPC reply.
const NESTED_REPOSITORY_STATUS_ENTRY_LIMIT = 200
// Network pushes have no Git default deadline; a stalled remote must not pin the commit button forever.
const NESTED_REPOSITORY_PUSH_TIMEOUT_MS = 5 * 60_000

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
        reuseLineStats?: boolean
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
      const canonicalRoot = await canonicalNestedRepositoryRoot(rootPath)
      const gitOptions = getLocalGitOptionsForRegisteredWorktree(store, args.rootPath, rootPath)
      const repositoryPaths = Array.isArray(args.repositoryPaths)
        ? args.repositoryPaths.slice(0, MAX_NESTED_REPOSITORY_READS)
        : []
      const entries = await mapWithConcurrency(
        repositoryPaths,
        NESTED_REPOSITORY_STATUS_CONCURRENCY,
        async (requestedPath): Promise<NestedRepositoryStatusEntry> => {
          try {
            const repositoryPath = await resolveNestedRepositoryPathFromCanonicalRoot(
              canonicalRoot,
              requestedPath
            )
            const status = await getStatus(repositoryPath, {
              ...gitOptions,
              admissionTier: 'background',
              includeUpstreamStatus: false,
              ...(args.reuseLineStats === true ? { reuseLineStats: true } : {}),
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
        async (rootPath, gitOptions) => {
          const repositoryPath = await resolveNestedRepositoryPath(rootPath, args.repositoryPath)
          const filePath = await validateGitRelativeFilePathAsync(repositoryPath, args.filePath)
          const oldPath = args.oldPath
            ? await validateGitRelativeFilePathAsync(repositoryPath, args.oldPath)
            : undefined
          return getDiff(repositoryPath, filePath, args.staged, args.compareAgainstHead, {
            ...gitOptions,
            admissionTier: 'interactive',
            ...getGitDiffEncodingOptions(
              args.encoding?.fileEncoding,
              args.encoding?.guessFileEncoding
            ),
            ...(oldPath ? { oldPath } : {})
          })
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
        scope?: unknown
        connectionId?: string
      }
    ): Promise<void> => {
      if (args.connectionId) {
        throw new Error('Nested repository changes are only available locally')
      }
      requireReachableGitRoute(getConnectionExecutionHostId(args.connectionId))
      const scope = parseGitStageWorktreeScope(args.scope)
      const rootPath = await resolveRegisteredWorktreePath(args.rootPath, store)
      const repositoryPath = await resolveNestedRepositoryPath(rootPath, args.repositoryPath)
      const gitOptions = getLocalGitOptionsForRegisteredWorktree(store, args.rootPath, rootPath)
      const options = { ...gitOptions, admissionTier: 'interactive' as const }
      // A capped listing cannot name every change; stage the repository scope on the host instead.
      if (args.action === 'stage' && scope) {
        await stageWorktreeChanges(repositoryPath, scope, options)
        return
      }
      const filePaths = Array.isArray(args.filePaths)
        ? await Promise.all(
            args.filePaths.map((p) =>
              validateGitRelativeFilePathAsync(repositoryPath, p, { preserveSymlink: true })
            )
          )
        : []
      if (filePaths.length === 0) {
        return
      }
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
      const repositoryPath = await resolveNestedRepositoryPath(rootPath, args.repositoryPath)
      return commitChanges(repositoryPath, args.message, {
        ...getLocalGitOptionsForRegisteredWorktree(store, args.rootPath, rootPath),
        admissionTier: 'interactive'
      })
    }
  )

  ipc.handle(
    'git:nestedResolveConflict',
    async (
      _event,
      args: {
        rootPath: string
        repositoryPath: string
        filePath: string
        resolution: ConflictResolution
        connectionId?: string
      }
    ): Promise<void> => {
      if (!CONFLICT_RESOLUTIONS.includes(args.resolution)) {
        throw new Error('Unknown conflict resolution')
      }
      if (args.connectionId) {
        throw new Error('Nested repository conflicts are only available locally')
      }
      requireReachableGitRoute(getConnectionExecutionHostId(args.connectionId))
      const rootPath = await resolveRegisteredWorktreePath(args.rootPath, store)
      const repositoryPath = await resolveNestedRepositoryPath(rootPath, args.repositoryPath)
      const filePath = await validateGitRelativeFilePathAsync(repositoryPath, args.filePath, {
        preserveSymlink: true
      })
      await resolveConflict(repositoryPath, filePath, args.resolution, {
        ...getLocalGitOptionsForRegisteredWorktree(store, args.rootPath, rootPath),
        admissionTier: 'interactive'
      })
    }
  )

  ipc.handle(
    'git:nestedPush',
    async (
      _event,
      args: { rootPath: string; repositoryPath: string; connectionId?: string }
    ): Promise<void> => {
      if (args.connectionId) {
        throw new Error('Nested repository pushes are only available locally')
      }
      requireReachableGitRoute(getConnectionExecutionHostId(args.connectionId))
      const rootPath = await resolveRegisteredWorktreePath(args.rootPath, store)
      const repositoryPath = await resolveNestedRepositoryPath(rootPath, args.repositoryPath)
      await gitPush(repositoryPath, false, undefined, {
        ...getLocalGitOptionsForRegisteredWorktree(store, args.rootPath, rootPath),
        admissionTier: 'interactive',
        signal: AbortSignal.timeout(NESTED_REPOSITORY_PUSH_TIMEOUT_MS)
      })
    }
  )
}
