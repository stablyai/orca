import { ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../../lazy-ipc-handle-group'
import type {
  GitBranchCompareResult,
  GitCommitCompareResult
} from '../../../../shared/git/diff/git-diff-compare-types'
import { getBranchCompare } from '../../../git/source-control/comparisons/branch-compare'
import { getCommitCompare } from '../../../git/source-control/comparisons/commit-compare'
import { resolveRegisteredWorktreePath } from '../../worktrees/removal/registered-worktree-roots-cache'
import { getLocalGitOptionsForRegisteredWorktree } from '../../worktrees/local-worktree-runtime-options'
import { validateFullGitObjectId } from '../../../filesystem/local-file-io/filesystem-path-containment'
import type { FilesystemHandlerContext } from '../filesystem-handler-context'
import type { GitAdmissionTier } from '../../../../shared/rpc-contract/source-control/git-admission-tier-params'
import { requireReachableGitRoute } from '../../../providers/execution-host-provider-dispatch'
import { getConnectionExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { assertWslUncPathRunning } from '../../../wsl/filesystem/wsl-unc-access-gate'
import { broadcastWhenRefusedWslDistroRuns } from '../../preflight/preflight-wsl-refusal-retry'
import { isWslDistroStillUsedByProjects } from '../wsl-distro-still-used'

export function registerGitRemoteCompareHandlers(
  context: FilesystemHandlerContext,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  const { store } = context

  ipc.handle(
    'git:branchCompare',
    async (
      _event,
      args: {
        worktreePath: string
        baseRef: string
        connectionId?: string
        admissionTier?: GitAdmissionTier
      }
    ): Promise<GitBranchCompareResult> => {
      requireReachableGitRoute(getConnectionExecutionHostId(args.connectionId))
      let worktreePath: string
      let gitOptions: ReturnType<typeof getLocalGitOptionsForRegisteredWorktree>
      try {
        // A 30 s poll while Source Control shows the branch: its Git would boot a stopped WSL distro (E9).
        await assertWslUncPathRunning(args.worktreePath)
        worktreePath = await resolveRegisteredWorktreePath(args.worktreePath, store)
        gitOptions = getLocalGitOptionsForRegisteredWorktree(store, args.worktreePath, worktreePath)
        await assertWslUncPathRunning(worktreePath, gitOptions.wslDistro)
      } catch (error) {
        // The running signal tells the renderer to re-ask once the distro runs, however it starts.
        void broadcastWhenRefusedWslDistroRuns(error, {
          key: 'git-branch-compare',
          stillWanted: (distro) => isWslDistroStillUsedByProjects(store, distro)
        })
        throw error
      }
      return getBranchCompare(worktreePath, args.baseRef, {
        ...gitOptions,
        ...(args.admissionTier ? { admissionTier: args.admissionTier } : {})
      })
    }
  )

  ipc.handle(
    'git:commitCompare',
    async (
      _event,
      args: { worktreePath: string; commitId: string; connectionId?: string }
    ): Promise<GitCommitCompareResult> => {
      const commitId = validateFullGitObjectId(args.commitId, 'commitId')
      requireReachableGitRoute(getConnectionExecutionHostId(args.connectionId))
      const worktreePath = await resolveRegisteredWorktreePath(args.worktreePath, store)
      const gitOptions = getLocalGitOptionsForRegisteredWorktree(
        store,
        args.worktreePath,
        worktreePath
      )
      return getCommitCompare(worktreePath, commitId, gitOptions)
    }
  )
}
