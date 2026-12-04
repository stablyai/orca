import { archiveHookRanFrom } from '../../../../shared/worktree/removal/archive-hook-decision'
import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import { worktreeRemovalLifetime } from '../../../workspaces/removal/worktree-removal-lifetime'
import type { GitPushTarget, GitWorktreeInfo } from '../../../../shared/worktree/types'
import { isCheckoutMarkerAbsentForArchiveHook } from '../../../workspaces/removal/worktree-removal-gitdir-identity'
import { clearFailedWorktreeRemovalRecord } from '../../../workspaces/removal/worktree-removal-table'
import type { RemoveWorktreeResult } from '../../../../shared/worktree/create-types'
import type { ArchiveHookOverride } from '../../../../shared/worktree/removal/archive-hook-removal-gate'
import { gateWorktreeRemovalOnArchiveHook } from '../../../workspaces/removal/worktree-archive-hook-gate'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { LocalProjectWorktreeGitOptions } from '../../../workspaces/execution-host/project-runtime-git-options'
import { runHook } from '../../../workspace-hooks/hooks'
import { loadArchiveHooksForRemoval } from '../../../workspace-hooks/archive-hook-trust-content'
import { mergeWorktreeSharedLinkPaths } from '../../../git/worktrees/content-paths/worktree-shared-directories'
import { prepareRegisteredLocalWorktreeRemoval } from '../../../ipc/worktrees/removal/registered-local-worktree-preflight'
import { cleanupRemovedWorktreePushTarget } from './runtime-worktree-push-target-cleanup'
export { cleanupRemovedWorktreePushTarget } from './runtime-worktree-push-target-cleanup'
import type { RuntimePreservedBranchCleanup } from '../../repositories/runtime-preserved-branch-cleanup'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type {
  ArchiveHookRemovalOptions,
  RuntimeWorktreeRemovalTarget
} from '../catalog/runtime-worktree-selection'
import {
  removesInBackground,
  startBackgroundWorktreeRemoval,
  waitForPendingWorktreeRemoval,
  waitForWorktreeRemovalAcceptance
} from '../../../workspaces/removal/worktree-background-removal'
import { localBranchExists } from '../../../git/worktrees/removal/worktree-removal'
import { normalizeLocalBranchRef } from '../../../git/worktrees/worktree-operation-options'
import { finishAlreadyRemovedLocalWorktree } from '../../../workspaces/removal/already-removed-local-worktree'
import { runSerializedWorktreeRemovalAcceptance } from '../../../workspaces/removal/worktree-removal-acceptance-queue'
import { finishRuntimeLocalWorktreeRemoval } from './runtime-local-worktree-removal-finish'

/** Runs after the previous same-repo removal was accepted; see runSerializedWorktreeRemovalAcceptance. */
export function removeRuntimeRegisteredLocalWorktree(
  args: RegisteredLocalWorktreeRemovalArgs
): Promise<RemoveWorktreeResult & { warning?: string }> {
  return runSerializedWorktreeRemovalAcceptance(
    args.repo.path,
    async (): Promise<RemoveWorktreeResult & { warning?: string }> => {
      // Recheck after queue wait: another client may already have accepted this deletion.
      if (waitForPendingWorktreeRemoval(args.target.id, undefined, args.requestedDeleteBranch)) {
        await waitForWorktreeRemovalAcceptance(args.target.id)
        return { removing: true }
      }
      // Held from before the archive hook: quitting mid-hook must not strand a half-torn-down checkout.
      return removesInBackground(args.registeredWorktree.path, args.localOptions) ||
        args.archiveHook.runHooks === true
        ? worktreeRemovalLifetime.withPreparation(() =>
            acceptRuntimeRegisteredLocalWorktreeRemoval(args)
          )
        : acceptRuntimeRegisteredLocalWorktreeRemoval(args)
    }
  )
}

type RegisteredLocalWorktreeRemovalArgs = Parameters<
  typeof acceptRuntimeRegisteredLocalWorktreeRemoval
>[0]

async function acceptRuntimeRegisteredLocalWorktreeRemoval(args: {
  repo: Repo
  target: RuntimeWorktreeRemovalTarget
  registeredWorktree: GitWorktreeInfo
  removedPushTarget: GitPushTarget | undefined
  store: RuntimeStore
  localOptions: LocalProjectWorktreeGitOptions
  hasLocalOptions: boolean
  force: boolean
  /** allowFailedArchiveHook waives a FAILED hook, never implied by `force` (#19334). */
  archiveHook: ArchiveHookRemovalOptions
  allowUnverifiedPtyStop: boolean
  deleteBranch: boolean
  /** This removal archives the workspace rather than deleting it. */
  isArchive: boolean
  /** Legacy callers join accepted policy; explicit requests must match it. */
  requestedDeleteBranch?: boolean
  acquireWatcherRemoval: (path: string) => Promise<{ finish: (removed: boolean) => Promise<void> }>
  stopPtys: () => Promise<void>
  /** Runs after every refusal and the teardown, before any checkout file is deleted. */
  beforeCheckoutDelete?: (worktree: GitWorktreeInfo) => Promise<void>
  closeWatchers: (path: string) => Promise<void>
  preserveBranchHead: RuntimePreservedBranchCleanup['preserveHead']
  finishRemoval: (
    result: RemoveWorktreeResult | undefined,
    rememberBranch: boolean,
    // Archive hooks may move the branch; re-read the fallback head afterward.
    fallbackHead: string | undefined
  ) => void | Promise<void>
  /** Fired when Git finished, not on acceptance. */
  onRemoved: () => void
  publish: () => void
}): Promise<RemoveWorktreeResult & { warning?: string }> {
  const { repo, registeredWorktree, localOptions } = args
  const canonicalPath = registeredWorktree.path
  const signal = worktreeRemovalLifetime.signal
  const { hooks, sharedDirectories } = await waitForPromiseWithSignal(
    loadArchiveHooksForRemoval(repo, args.archiveHook, signal),
    signal
  )
  const linkedPaths = mergeWorktreeSharedLinkPaths(repo.symlinkPaths, sharedDirectories)
  const preflight = {
    repo,
    registeredWorktree,
    force: args.force,
    localOptions,
    hasLocalOptions: args.hasLocalOptions,
    linkedPaths
  }
  // A hook that releases resources must not run for a delete the lock/dirty/identity checks would refuse.
  let prepared = await waitForPromiseWithSignal(
    prepareRegisteredLocalWorktreeRemoval(preflight),
    signal
  )
  if (prepared && args.isArchive && prepared.guard.markerOptions.forbidAnyMarker) {
    throw new Error('Only a linked Git worktree that is still on disk can be archived.')
  }
  let warning: string | undefined
  // Archive refusal precedes PTY stop and Git deletion; failure must leave them untouched (#19334).
  let archiveHookOverride: ArchiveHookOverride | undefined
  let archiveHookRan: boolean | null = false
  if (
    prepared &&
    hooks?.scripts.archive &&
    args.archiveHook.runHooks === true &&
    !prepared.markerMissing &&
    !prepared.guard.markerOptions.forbidAnyMarker &&
    !(await isCheckoutMarkerAbsentForArchiveHook(canonicalPath, localOptions))
  ) {
    const originalGuard = prepared.guard
    const result = await runHook(
      'archive',
      canonicalPath,
      repo,
      undefined,
      args.hasLocalOptions ? localOptions : undefined,
      { identity: { worktreeId: args.target.id }, hooks, signal }
    )
    archiveHookRan = archiveHookRanFrom(result)
    archiveHookOverride = gateWorktreeRemovalOnArchiveHook({
      worktreePath: canonicalPath,
      result,
      allowFailure: args.archiveHook.allowFailedArchiveHook === true,
      shutdownSignal: signal
    })
    // The hook may move the branch, change lock/dirty state, or remove the checkout itself. Keep the original identity guard.
    prepared = await waitForPromiseWithSignal(
      prepareRegisteredLocalWorktreeRemoval({ ...preflight, checkoutGuard: originalGuard }),
      signal
    )
    if (prepared) {
      await originalGuard.verify()
    }
  } else if (hooks?.scripts.archive && args.archiveHook.runHooks !== true) {
    warning = `orca.yaml archive hook skipped for ${canonicalPath}; pass --run-hooks to run it.`
    console.warn(`[hooks] ${warning}`)
  }

  const acceptedFields = {
    ...(archiveHookOverride ? { archiveHookOverride } : {}),
    archiveHookRan,
    ...(warning ? { warning } : {})
  }
  if (!prepared) {
    const branch = normalizeLocalBranchRef(registeredWorktree.branch)
    // The hook removed the checkout; if it also deleted the branch, there is nothing to restore.
    if (args.isArchive && !(await localBranchExists(repo.path, branch, localOptions))) {
      throw new Error(`Branch "${branch}" no longer exists, so this workspace cannot be archived.`)
    }
    const result = await finishAlreadyRemovedLocalWorktree({
      repoId: repo.id,
      repoPath: repo.path,
      worktree: registeredWorktree,
      deleteBranch: args.deleteBranch,
      localOptions,
      acquireWatcherRemoval: args.acquireWatcherRemoval,
      teardown: async () => {
        await args.stopPtys()
        await args.beforeCheckoutDelete?.(registeredWorktree)
      }
    })
    try {
      await cleanupRemovedWorktreePushTarget(args)
    } finally {
      clearFailedWorktreeRemovalRecord(args.target.id)
      await args.finishRemoval(result, true, registeredWorktree.head)
    }
    args.publish()
    return { ...result, ...acceptedFields }
  }
  const { refreshed, guard, removeLinkedPaths } = prepared
  if (args.isArchive && guard.markerOptions.forbidAnyMarker) {
    throw new Error('Only a linked Git worktree that is still on disk can be archived.')
  }

  const background = removesInBackground(canonicalPath, localOptions)
  const prepare = async (): Promise<RemoveWorktreeResult> => {
    const gate = await args.acquireWatcherRemoval(canonicalPath)
    let accepted = false
    try {
      await args.stopPtys()
      if (args.beforeCheckoutDelete) {
        await guard.verify()
      }
      await args.beforeCheckoutDelete?.(refreshed)
      await removeLinkedPaths()
      accepted = true
    } finally {
      if (!accepted) {
        await gate.finish(false)
      }
    }
    const runFinish = (stopSignal?: AbortSignal) =>
      finishRuntimeLocalWorktreeRemoval(
        args,
        refreshed,
        gate,
        stopSignal,
        guard.verify,
        guard.markerOptions
      )
    if (!background) {
      const { result } = await runFinish()
      args.publish()
      return { ...result, ...acceptedFields }
    }
    // After all refusals, detach slow Git deletion so request timeout cannot cancel it; clients follow the removing marker.
    void startBackgroundWorktreeRemoval({
      removal: {
        worktreeId: args.target.id,
        repoId: repo.id,
        repoPath: repo.path,
        worktree: refreshed,
        gitdir: guard.gitdir,
        deleteBranch: args.deleteBranch,
        force: args.force
      },
      run: async (stopSignal) => {
        const { result, notifyRemoved } = await runFinish(stopSignal)
        if (notifyRemoved) {
          args.onRemoved()
        }
        // A request joining this delete later still learns whether the hook ran.
        return { ...result, archiveHookRan }
      },
      publish: () => args.publish(),
      admissionFailed: () => gate.finish(false)
    })
    await waitForWorktreeRemovalAcceptance(args.target.id)
    return { removing: true, ...acceptedFields }
  }
  return prepare()
}

export type RuntimeLocalWorktreeRemovalFinishArgs = Pick<
  Parameters<typeof acceptRuntimeRegisteredLocalWorktreeRemoval>[0],
  | 'repo'
  | 'removedPushTarget'
  | 'store'
  | 'localOptions'
  | 'force'
  | 'deleteBranch'
  | 'closeWatchers'
  | 'preserveBranchHead'
  | 'finishRemoval'
> & { target: { id: string } }
