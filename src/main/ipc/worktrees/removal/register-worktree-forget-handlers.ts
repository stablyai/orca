import type { IpcHandleRegistrar } from '../../lazy-ipc-handle-group'
import type {
  RemoveWorktreeResult,
  ForceDeleteWorktreeBranchReply
} from '#shared/worktree/create-types'
import { parseWorktreeId } from '../../../workspaces/paths/worktree-logic'
import {
  assertWorktreeRemovalProjectStillOrphaned,
  resolveWorktreeRemovalRepoOwner
} from '../../../workspaces/removal/worktree-removal-repo-owner'
import {
  getRepoExecutionHostId,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { readWorktreeMetaForRepo } from '../../../persistence/host-qualified-worktree-meta'
import { rememberForgottenWorktreePaths } from '../../../workspaces/removal/forgotten-worktree-paths'

import type { Repo } from '../../../../shared/repository/repo-types'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import { getLocalPtyProvider } from '../../../providers/pty/registry'
import { clearProviderPtyState } from '../../pty/provider/state-cleanup'
import { killAllProcessesForWorktree } from '../../../runtime/workspaces/removal/lazy-worktree-teardown'
import { invalidateAuthorizedRootsCache } from '../../../workspaces/authorized-roots/registered-worktree-roots-cache'
import { preservedBranchCleanupScopeKey } from '../../../../shared/git/branches/preserved-branch-cleanup'
import {
  FOLDER_WORKSPACE_MESSAGE,
  notPendingMessage
} from '../../../../shared/git/branches/preserved-branch-force-delete-refusal'
import { cleanupUnusedWorktreePushTargetRemote } from '../../../git/remotes/worktree-push-target-reconciliation'
import { notifyWorktreesChanged } from '../../../workspaces/catalog/worktree-change-notifications'
import { notifyReposChanged } from '../../../runtime/events/repos-changed-notification'
import { SshHostNotServedError } from '../../../providers/ssh-host-not-served-error'
import { getLocalProjectWorktreeGitOptions } from '../../../workspaces/execution-host/project-runtime-git-options'
import {
  BranchRecoveryError,
  forceDeletePendingBranch
} from '../../../git/worktrees/removal/worktree-branch-removal'
import type { RemoveWorktreeArgs } from '../../../workspaces/removal/execution/worktree-removal-request'
import { getWorktreeRemovalInFlightKey } from '../../../workspaces/removal/execution/worktree-removal-coordinator'
import { getFolderWorkspaceRootId } from '../../../workspaces/catalog/folder-workspace-model'
import {
  removeWorktreeMetadataAndTransientState,
  resolveWorktreeRemovalOwnerHostId,
  settleTerminalServiceForRemoval
} from '../../../workspaces/removal/execution/worktree-removal-ownership'
import { resolveRepoForExecutionHost } from '../../../workspaces/removal/repo-host-ownership'
import {
  getPreservedBranchCleanupTarget,
  preservedBranchCleanupByScope,
  type PreservedBranchCleanupTarget
} from '../../../workspaces/removal/execution/preserved-branch-cleanup'
import type { WorktreeIpcContext } from '../worktree-ipc-context'
import {
  assertWslMoveProjectWritable,
  assertWslMoveRepoWritable,
  isWslMoveSourceHost
} from '../../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
import { teardownStops } from '../../../runtime/workspaces/removal/owned-session-teardown-policy'
import { joinCompatibleWorktreeForget, worktreeForgetOptionsKey } from './worktree-forget-in-flight'

export function registerWorktreeForgetHandlers(
  context: WorktreeIpcContext,
  ipc: IpcHandleRegistrar
): void {
  const { mainWindow, store, runtime, worktreeRemovalsInFlight } = context
  const deleting = new WeakSet<PreservedBranchCleanupTarget>()

  ipc.handle(
    'worktrees:forgetLocal',
    async (
      _event,
      request: Pick<RemoveWorktreeArgs, 'worktreeId' | 'hostId' | 'snapshotPruneBatchId'> & {
        requirePhysicalStop?: boolean
        requireOrphanedProject?: boolean
      }
    ): Promise<RemoveWorktreeResult> => {
      const args = await settleTerminalServiceForRemoval(context, request)
      const { repoId } = parseWorktreeId(args.worktreeId)
      // A paired server's rows here are residue; the caller asks that server instead.
      const assertStillOrphaned = (): void => {
        if (
          args.requireOrphanedProject === true &&
          parseExecutionHostId(args.hostId)?.kind !== 'runtime'
        ) {
          assertWorktreeRemovalProjectStillOrphaned(store, repoId, args.hostId)
        }
      }
      assertStillOrphaned()
      const repoOwner = resolveWorktreeRemovalRepoOwner(store, repoId, args.hostId)
      if (!args.hostId && repoOwner.kind === 'ambiguous') {
        throw new Error(
          `Workspace identity is ambiguous across hosts: ${args.worktreeId}. Retry with an explicit host.`
        )
      }
      const repo = repoOwner.kind === 'resolved' ? repoOwner.repo : undefined
      if (repo) {
        assertWslMoveRepoWritable(store, repo)
      } else if (isWslMoveSourceHost(args.hostId)) {
        assertWslMoveProjectWritable(store, { repoId })
      }
      // Match removal's repo-first coalescing key; metadata identifies only ownerless forgets.
      const inFlightKey = getWorktreeRemovalInFlightKey(
        args.worktreeId,
        repo
          ? getRepoExecutionHostId(repo)
          : (args.hostId ?? store.getWorktreeMeta(args.worktreeId)?.hostId)
      )
      const optionsKey = worktreeForgetOptionsKey(args.requirePhysicalStop === true)
      const joined = joinCompatibleWorktreeForget(
        worktreeRemovalsInFlight.get(inFlightKey),
        optionsKey,
        args.worktreeId
      )
      if (joined) {
        return joined
      }

      const forget = (async (): Promise<RemoveWorktreeResult> => {
        const isFolderRootOf = (candidate: Repo): boolean =>
          isFolderRepo(candidate) && args.worktreeId === getFolderWorkspaceRootId(candidate)
        const fallbackRepos = args.hostId
          ? store
              .getRepos()
              .filter((candidate) => getRepoExecutionHostId(candidate) === args.hostId)
          : store.getRepos()
        if (repo ? isFolderRootOf(repo) : fallbackRepos.some(isFolderRootOf)) {
          throw new Error(
            'Cannot delete the project root workspace. Remove the folder project instead.'
          )
        }

        const ownerHostId = resolveWorktreeRemovalOwnerHostId(
          store,
          args.worktreeId,
          repo,
          args.hostId
        )
        const ownerHost = parseExecutionHostId(ownerHostId)
        const externalHost = ownerHost?.kind === 'ssh' || ownerHost?.kind === 'runtime'
        // Off-host teardown must never include same-ID local inventory.
        await killAllProcessesForWorktree(args.worktreeId, {
          runtime,
          resolvedWorktreeId: args.worktreeId,
          ...(ownerHost?.kind === 'ssh' ? { resolvedConnectionId: ownerHost.targetId } : {}),
          ...(ownerHost?.kind === 'runtime'
            ? { resolvedRuntimeEnvironmentId: ownerHost.environmentId }
            : {}),
          localProvider: getLocalPtyProvider(),
          onPtyStopped: clearProviderPtyState,
          // Metadata removal must retire structured chats even when no provider child is attached.
          closeStructuredSessions: teardownStops('worktree-removal', 'structured-chat'),
          // Unreachable remote hosts stay best-effort; only a local stop can be proven.
          ...(args.requirePhysicalStop === true && !externalHost
            ? { requirePhysicalStop: true }
            : {}),
          ...(externalHost ? { includeProviderInventory: false, includeLocalRegistry: false } : {})
        }).catch((err) => {
          if (args.requirePhysicalStop === true && !externalHost) {
            throw err
          }
          console.warn(`[worktree-teardown] forget-local failed for ${args.worktreeId}:`, err)
        })

        // The project may have been registered again while terminals stopped.
        assertStillOrphaned()
        runtime.parts.workspaces.clearOptimisticReconcileToken(args.worktreeId)
        const forgottenMembers = repo
          ? readWorktreeMetaForRepo(store, args.worktreeId, repo)?.taskFolderMembers
          : undefined
        // Resolve omitted hosts too, or orphan cleanup purges the local partition and leaves remote state.
        removeWorktreeMetadataAndTransientState(
          { store, runtime },
          args.worktreeId,
          ownerHost?.id,
          args.snapshotPruneBatchId
        )
        if (
          repo &&
          rememberForgottenWorktreePaths(
            store,
            repo,
            parseWorktreeId(args.worktreeId).worktreePath,
            forgottenMembers
          )
        ) {
          // Renderers refresh their rows, so a stale copy cannot write the old lists back.
          notifyReposChanged(mainWindow)
        }
        // Cached authorization outlives metadata; invalidate it before the forgotten path can remain accessible.
        invalidateAuthorizedRootsCache()
        if (ownerHost?.id) {
          preservedBranchCleanupByScope.delete(
            preservedBranchCleanupScopeKey({ worktreeId: args.worktreeId, hostId: ownerHost.id })
          )
        } else {
          for (const [key, target] of preservedBranchCleanupByScope) {
            if (target.worktreeId === args.worktreeId) {
              preservedBranchCleanupByScope.delete(key)
            }
          }
        }
        notifyWorktreesChanged(mainWindow, repoId)
        return {}
      })()
      worktreeRemovalsInFlight.set(inFlightKey, { optionsKey, promise: forget })
      try {
        return await forget
      } finally {
        if (worktreeRemovalsInFlight.get(inFlightKey)?.promise === forget) {
          worktreeRemovalsInFlight.delete(inFlightKey)
        }
      }
    }
  )

  ipc.handle(
    'worktrees:forceDeletePreservedBranch',
    async (
      _event,
      args: {
        worktreeId: string
        branchName: string
        expectedHead: string
        supportsBranchRecovery?: true
        hostId?: ExecutionHostId
      }
    ): Promise<ForceDeleteWorktreeBranchReply> => {
      const { repoId } = parseWorktreeId(args.worktreeId)
      const cleanupTarget = getPreservedBranchCleanupTarget(
        args.worktreeId,
        args.branchName,
        args.expectedHead,
        args.hostId
      )
      const repo = resolveRepoForExecutionHost(store, repoId, cleanupTarget.hostId)
      if (!repo) {
        throw new Error(`Repo not found: ${repoId}`)
      }
      assertWslMoveRepoWritable(store, repo)
      if (isFolderRepo(repo)) {
        throw new Error(FOLDER_WORKSPACE_MESSAGE)
      }

      if (repo.connectionId) {
        throw new SshHostNotServedError(repo.connectionId)
      }
      const localWorktreeGitOptions = getLocalProjectWorktreeGitOptions(store, repo)
      const key = preservedBranchCleanupScopeKey(cleanupTarget)
      const isPending = () => preservedBranchCleanupByScope.get(key) === cleanupTarget
      if (deleting.has(cleanupTarget)) {
        throw new Error(notPendingMessage(args.branchName))
      }
      deleting.add(cleanupTarget)
      try {
        await forceDeletePendingBranch(repo.path, cleanupTarget, localWorktreeGitOptions, isPending)
      } catch (error) {
        if (error instanceof BranchRecoveryError) {
          if (isPending()) {
            preservedBranchCleanupByScope.delete(key)
          }
          if (args.supportsBranchRecovery === true) {
            return { branchRecovery: error.result.branchRecovery.status, message: error.message }
          }
        } else if (!isPending()) {
          throw new Error(notPendingMessage(args.branchName), { cause: error })
        }
        throw error
      } finally {
        deleting.delete(cleanupTarget)
      }
      if (isPending()) {
        preservedBranchCleanupByScope.delete(key)
      }
      await cleanupUnusedWorktreePushTargetRemote(
        repo.path,
        args.worktreeId,
        cleanupTarget,
        store,
        localWorktreeGitOptions,
        cleanupTarget.hostId
      )
      return { deleted: true }
    }
  )
}
