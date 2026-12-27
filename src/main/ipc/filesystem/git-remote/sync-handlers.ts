import type { IpcHandleRegistrar } from '../../lazy-ipc-handle-group'

import type { GitPushTarget } from '../../../../shared/worktree/types'
import type { GitUpstreamStatus } from '../../../../shared/git/status/git-status-types'
import type { GitUpstreamDivergedProbeMode } from '../../../../shared/git/remotes/git-upstream-status'
import { gitFetch } from '../../../git/remotes/remote'
import { gitSyncForkDefaultBranch } from '../../../git/remotes/fork-sync'
import { fetchGitHubForkParent } from '../../../github/client/fetch/repo-slug-upstream'
import { getUpstreamStatus } from '../../../git/source-control/upstream/upstream'
import { validateGitPushTarget } from '../../../git/remotes/push-target-validation'
import { resolveRegisteredWorktreePath } from '../../../workspaces/authorized-roots/registered-worktree-roots-cache'
import { getLocalGitOptionsForRegisteredWorktree } from '../../../workspaces/execution-host/local-worktree-runtime-options'
import {
  type GitForkSyncExpectedUpstream,
  type GitForkSyncResult,
  validateGitForkSyncExpectedUpstream
} from '../../../../shared/git/remotes/git-fork-sync'
import { materializeWorktreePushTargetRemote } from '../../../git/remotes/worktree-push-target-materialization'
import { ipcGitWorktreeTarget } from './ipc-git-worktree-target'
import type { FilesystemHandlerContext } from '../filesystem-handler-context'
import { requireReachableGitRoute } from '../../../providers/execution-host-provider-dispatch'
import { getConnectionExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { assertWslUncPathRunning } from '../../../wsl/filesystem/wsl-unc-access-gate'

export function registerGitRemoteSyncHandlers(
  context: FilesystemHandlerContext,
  ipc: IpcHandleRegistrar
): void {
  const { store } = context

  ipc.handle(
    'git:upstreamStatus',
    async (
      _event,
      args: {
        worktreePath: string
        connectionId?: string
        pushTarget?: GitPushTarget
        divergedProbeMode?: GitUpstreamDivergedProbeMode
      }
    ): Promise<GitUpstreamStatus> => {
      requireReachableGitRoute(getConnectionExecutionHostId(args.connectionId))
      // Background poll: its Git or UNC read would boot a stopped WSL distro.
      await assertWslUncPathRunning(args.worktreePath)
      const worktreePath = await resolveRegisteredWorktreePath(args.worktreePath, store)
      const gitOptions = getLocalGitOptionsForRegisteredWorktree(
        store,
        args.worktreePath,
        worktreePath
      )
      await assertWslUncPathRunning(worktreePath, gitOptions.wslDistro)
      const divergedProbeMode: GitUpstreamDivergedProbeMode =
        args.divergedProbeMode === 'fast' ? 'fast' : 'exact'
      return getUpstreamStatus(worktreePath, args.pushTarget, {
        ...gitOptions,
        divergedProbeMode
      })
    }
  )

  ipc.handle(
    'git:fetch',
    async (
      _event,
      args: {
        worktreePath: string
        worktreeId?: string
        connectionId?: string
        pushTarget?: GitPushTarget
        forSync?: boolean
      }
    ): Promise<void> => {
      requireReachableGitRoute(getConnectionExecutionHostId(args.connectionId))
      const worktreePath = await resolveRegisteredWorktreePath(args.worktreePath, store)
      const gitOptions = getLocalGitOptionsForRegisteredWorktree(
        store,
        args.worktreePath,
        worktreePath
      )
      const materializedPushTarget = args.pushTarget
        ? await materializeWorktreePushTargetRemote(
            worktreePath,
            args.pushTarget,
            store,
            undefined,
            gitOptions,
            ipcGitWorktreeTarget(args)
          )
        : undefined
      if (materializedPushTarget) {
        await validateGitPushTarget(worktreePath, materializedPushTarget, {
          ...gitOptions,
          admissionTier: 'interactive'
        })
      }
      await gitFetch(
        worktreePath,
        materializedPushTarget,
        {
          ...gitOptions,
          admissionTier: 'interactive'
        },
        args.forSync
      )
    }
  )

  ipc.handle(
    'git:syncFork',
    async (
      _event,
      args: {
        worktreePath: string
        connectionId?: string
        expectedUpstream: GitForkSyncExpectedUpstream
        background?: boolean
      }
    ): Promise<GitForkSyncResult> => {
      const expectedUpstream = validateGitForkSyncExpectedUpstream(args.expectedUpstream, {
        required: true
      })
      requireReachableGitRoute(getConnectionExecutionHostId(args.connectionId))
      // Safe-auto sync runs on catalog load, not a user act: never start a stopped WSL distro.
      if (args.background === true) {
        await assertWslUncPathRunning(args.worktreePath)
      }
      const worktreePath = await resolveRegisteredWorktreePath(args.worktreePath, store)
      const gitOptions = getLocalGitOptionsForRegisteredWorktree(
        store,
        args.worktreePath,
        worktreePath
      )
      if (args.background === true) {
        await assertWslUncPathRunning(worktreePath, gitOptions.wslDistro)
      }
      const syncGitOptions = {
        ...gitOptions,
        admissionTier: 'interactive' as const
      }
      return gitSyncForkDefaultBranch(worktreePath, expectedUpstream, {
        ...syncGitOptions,
        resolveForkParent: (_originPath, signal) =>
          fetchGitHubForkParent(worktreePath, null, {
            localGitExecOptions: syncGitOptions,
            signal
          })
      })
    }
  )
}
