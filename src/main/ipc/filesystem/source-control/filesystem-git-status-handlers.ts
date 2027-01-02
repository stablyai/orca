import {
  getGitDiffEncodingOptions,
  type GitDiffEncodingOptions
} from '#shared/git/diff/git-diff-encoding'
import type { IpcHandleRegistrar } from '../../lazy-ipc-handle-group'
import type {
  GitConflictOperation,
  GitStagingArea,
  GitStatusResult
} from '#shared/git/status/git-status-types'
import type { GitDiffResult } from '#shared/git/diff/git-diff-compare-types'
import type { GitStatusRefBindingRequest as GitStatusUpstreamRefWatchRequest } from '../../../workspaces/watchers/git-directory/worktree-git-status-ref-watch'
import type { GitAdmissionTier } from '#shared/rpc-contract/source-control/git-admission-tier-params'
import { getStatus } from '../../../git/source-control/status/status-read'
import { getSubmoduleStatus } from '../../../git/source-control/submodules/submodule-status'
import { detectConflictOperation } from '../../../git/source-control/mutations/git-conflict-operation'
import { readFolderAwareDiff } from '../../../source-control/original-folder-diff'
import { getDiff } from '../../../git/source-control/diffs/file-diff'
import { isGitWorktreeMutationInFlight } from '../../../git/command-runner/git-worktree-mutation-state'
import type { GitMutationInFlight } from '#shared/git/commands/git-mutation-in-flight'
import { checkIgnoredPaths } from '../../../git/source-control/ignores/check-ignored-paths'
import {
  appendFolderToGitignore,
  findKnownHugeFolderPathsToIgnore
} from '../../../git/source-control/ignores/huge-folder-ignore'
import { resolveRegisteredWorktreePath } from '../../../workspaces/authorized-roots/registered-worktree-roots-cache'
import { validateGitRelativeFilePath } from '../../../filesystem/local-file-io/filesystem-path-containment'
import {
  getLocalGitOptionsForRegisteredWorktree,
  getLocalGitOptionsForRepo,
  getLocalRepoForRegisteredWorktree
} from '../../../workspaces/execution-host/local-worktree-runtime-options'
import { getWorktreeSharedLinkPathsAsync } from '../../../git/worktrees/content-paths/worktree-shared-directories'
import { applyGitStatusUpstreamRefWatchRequest } from '../../../workspaces/watchers/git-directory/git-status-upstream-ref-watch-request'
import type { FilesystemHandlerContext } from '../filesystem-handler-context'
import {
  readWorktreeGitUnlessWslStopped,
  wslWakeDistrosForWorktree
} from './wsl-gated-worktree-git-read'
import { requireReachableGitRoute } from '../../../providers/execution-host-provider-dispatch'
import { broadcastWhenRefusedWslDistroRuns } from '../../preflight/preflight-wsl-refusal-retry'
import { wslDistrosInUseBy } from '../wsl-distro-still-used'
import { getConnectionExecutionHostId } from '#shared/execution-host/execution-host'
import {
  assertWslUncPathRunning,
  noteWslDistroWokenForPath,
  runAsWslUserAct
} from '../../../wsl/filesystem/wsl-unc-access-gate'

export function registerFilesystemGitStatusHandlers(
  context: FilesystemHandlerContext,
  ipc: IpcHandleRegistrar
): void {
  const { store, gitStatusCancellations } = context
  ipc.handle(
    'git:status',
    async (
      event,
      args: {
        worktreePath: string
        connectionId?: string
        admissionTier?: GitAdmissionTier
        includeIgnored?: boolean
        includeLineStats?: boolean
        includeUpstreamStatus?: boolean
        bypassEffectiveUpstreamNegativeCache?: boolean
        reuseLineStats?: boolean
        branchLineTotalMergeBase?: string
        requestToken?: string
        /** The active workspace's first status: a user act that may start its WSL distro. */
        wakeWslDistro?: boolean
      }
    ): Promise<GitStatusResult> => {
      const controller = gitStatusCancellations.begin(event, args.requestToken)
      const options = {
        includeIgnored: args.includeIgnored ?? false,
        admissionTier: args.admissionTier ?? ('status' as const),
        ...(args.includeLineStats === false ? { includeLineStats: false } : {}),
        ...(args.includeUpstreamStatus === false ? { includeUpstreamStatus: false } : {}),
        ...(args.reuseLineStats === true ? { reuseLineStats: true } : {}),
        ...(args.branchLineTotalMergeBase === undefined
          ? {}
          : { branchLineTotalMergeBase: args.branchLineTotalMergeBase }),
        ...(args.bypassEffectiveUpstreamNegativeCache === true
          ? { bypassEffectiveUpstreamNegativeCache: true }
          : {}),
        ...(controller ? { signal: controller.signal } : {})
      }
      try {
        requireReachableGitRoute(getConnectionExecutionHostId(args.connectionId))
        // The active workspace's first status is a user act: it may start its stopped WSL distro.
        const wakeDistros = args.wakeWslDistro
          ? await wslWakeDistrosForWorktree(store, args.worktreePath)
          : []
        const actStartedAt = performance.now()
        const status = await runAsWslUserAct(wakeDistros, async () => {
          // Background poll: its Git or UNC read would boot a stopped WSL distro.
          await assertWslUncPathRunning(args.worktreePath)
          const worktreePath = await resolveRegisteredWorktreePath(args.worktreePath, store)
          // Reuse one registered-worktree lookup for frequent status polls and repo metadata reads.
          const repo = getLocalRepoForRegisteredWorktree(store, args.worktreePath, worktreePath)
          const gitOptions = getLocalGitOptionsForRepo(store, repo)
          await assertWslUncPathRunning(worktreePath, gitOptions.wslDistro)
          const sharedLinkPaths = repo ? await getWorktreeSharedLinkPathsAsync(repo) : []
          return getStatus(worktreePath, {
            ...options,
            ...gitOptions,
            ...(sharedLinkPaths.length > 0 ? { sharedLinkPaths } : {})
          })
        })
        for (const distro of wakeDistros) {
          noteWslDistroWokenForPath(args.worktreePath, distro, actStartedAt)
        }
        return status
      } catch (error) {
        // Polls may be paused (hidden window); the running signal re-asks once the distro runs.
        void broadcastWhenRefusedWslDistroRuns(error, {
          key: 'git-status',
          inUse: wslDistrosInUseBy(store)
        })
        throw error
      } finally {
        gitStatusCancellations.finish(event, args.requestToken, controller)
      }
    }
  )

  ipc.handle('git:cancelStatus', (event, args: { requestToken: string }): void => {
    gitStatusCancellations.cancel(event, args.requestToken)
  })

  ipc.handle(
    'git:setStatusUpstreamRefWatch',
    (_event, args: GitStatusUpstreamRefWatchRequest): Promise<void> =>
      applyGitStatusUpstreamRefWatchRequest(store, args)
  )

  // Parent status exposes only gitlinks; read inner changes from each submodule worktree.
  ipc.handle(
    'git:submoduleStatus',
    async (
      event,
      args: {
        worktreePath: string
        submodulePath: string
        connectionId?: string
        area?: GitStagingArea
        uncommittedOnly?: boolean
        admissionTier?: GitAdmissionTier
        requestToken?: string
      }
    ): Promise<GitStatusResult> => {
      const controller = gitStatusCancellations.begin(event, args.requestToken)
      try {
        requireReachableGitRoute(getConnectionExecutionHostId(args.connectionId))
        // Re-read on every status change: a background poll, so it never starts a stopped WSL distro.
        return await readWorktreeGitUnlessWslStopped(
          store,
          args.worktreePath,
          false,
          (worktreePath, gitOptions) =>
            getSubmoduleStatus(worktreePath, args.submodulePath, {
              ...gitOptions,
              ...(args.area === 'staged' ? { staged: true } : {}),
              ...(args.uncommittedOnly === true ? { uncommittedOnly: true } : {}),
              ...(args.admissionTier ? { admissionTier: args.admissionTier } : {}),
              ...(controller ? { signal: controller.signal } : {})
            })
        )
      } finally {
        gitStatusCancellations.finish(event, args.requestToken, controller)
      }
    }
  )

  ipc.handle(
    'git:checkIgnored',
    async (
      _event,
      args: { worktreePath: string; paths: string[]; connectionId?: string }
    ): Promise<string[]> => {
      requireReachableGitRoute(getConnectionExecutionHostId(args.connectionId))
      return readWorktreeGitUnlessWslStopped(
        store,
        args.worktreePath,
        false,
        (worktreePath, gitOptions) =>
          checkIgnoredPaths(
            worktreePath,
            args.paths.map((p) => validateGitRelativeFilePath(worktreePath, p)),
            gitOptions
          )
      )
    }
  )

  ipc.handle(
    'git:findHugeFoldersToIgnore',
    async (_event, args: { worktreePath: string }): Promise<string[]> =>
      readWorktreeGitUnlessWslStopped(store, args.worktreePath, false, (worktreePath, gitOptions) =>
        findKnownHugeFolderPathsToIgnore(worktreePath, gitOptions)
      )
  )

  ipc.handle(
    'git:appendGitignore',
    async (_event, args: { worktreePath: string; folderName: string }): Promise<boolean> =>
      // The toast's Add click is a user act, so it may start a stopped WSL distro.
      readWorktreeGitUnlessWslStopped(store, args.worktreePath, true, (worktreePath, gitOptions) =>
        appendFolderToGitignore(worktreePath, args.folderName, gitOptions)
      )
  )

  // Filesystem probes clear inactive-worktree conflict badges without a full Git status.
  ipc.handle(
    'git:conflictOperation',
    async (
      _event,
      args: { worktreePath: string; connectionId?: string }
    ): Promise<GitConflictOperation> => {
      requireReachableGitRoute(getConnectionExecutionHostId(args.connectionId))
      // A 3 s poll for inactive worktrees: its UNC reads would boot a stopped WSL distro.
      await assertWslUncPathRunning(args.worktreePath)
      const worktreePath = await resolveRegisteredWorktreePath(args.worktreePath, store)
      const gitOptions = getLocalGitOptionsForRegisteredWorktree(
        store,
        args.worktreePath,
        worktreePath
      )
      return detectConflictOperation(worktreePath, gitOptions)
    }
  )

  ipc.handle(
    'git:mutationInFlight',
    async (
      _event,
      args: { worktreePath: string; connectionId?: string }
    ): Promise<GitMutationInFlight> => {
      requireReachableGitRoute(getConnectionExecutionHostId(args.connectionId))
      const worktreePath = await resolveRegisteredWorktreePath(args.worktreePath, store)
      const gitOptions = getLocalGitOptionsForRegisteredWorktree(
        store,
        args.worktreePath,
        worktreePath
      )
      return { inFlight: await isGitWorktreeMutationInFlight(worktreePath, gitOptions) }
    }
  )

  ipc.handle(
    'git:diff',
    async (
      _event,
      args: {
        worktreePath: string
        filePath: string
        staged: boolean
        stagedInSubmodule?: boolean
        compareAgainstHead?: boolean
        encoding?: GitDiffEncodingOptions
        oldPath?: string
        connectionId?: string
        /** Showing the diff tab or its Retry: a user act that may start a stopped WSL distro. */
        wakeWslDistro?: boolean
        taskFolderWorktreeId?: string
      }
    ): Promise<GitDiffResult> => {
      requireReachableGitRoute(getConnectionExecutionHostId(args.connectionId))
      return readWorktreeGitUnlessWslStopped(
        store,
        args.worktreePath,
        args.wakeWslDistro,
        (worktreePath, gitOptions, repo) =>
          readFolderAwareDiff(
            store,
            repo,
            {
              staged: args.staged,
              gitOptions,
              worktreePath,
              filePath: validateGitRelativeFilePath(worktreePath, args.filePath),
              oldPath: args.oldPath
                ? validateGitRelativeFilePath(worktreePath, args.oldPath)
                : undefined
            },
            (paths) =>
              getDiff(paths.worktreePath, paths.filePath, args.staged, args.compareAgainstHead, {
                ...gitOptions,
                admissionTier: 'interactive',
                stagedInSubmodule: args.stagedInSubmodule,
                ...getGitDiffEncodingOptions(
                  args.encoding?.fileEncoding,
                  args.encoding?.guessFileEncoding
                ),
                ...(paths.oldPath ? { oldPath: paths.oldPath } : {})
              })
          ),
        args.taskFolderWorktreeId
      )
    }
  )
}
