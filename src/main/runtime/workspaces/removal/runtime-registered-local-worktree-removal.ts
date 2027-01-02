import { worktreeRemovalLifetime } from '../../../workspaces/removal/worktree-removal-lifetime'
import type { GitPushTarget, GitWorktreeInfo } from '../../../../shared/worktree/types'
import { nativeWindowsMarkerMissing } from '../../../git/worktrees/removal/windows-worktree-removal'
import { isCheckoutMarkerAbsentForArchiveHook } from '../../../workspaces/removal/worktree-removal-gitdir-identity'
import { clearFailedWorktreeRemovalRecord } from '../../../workspaces/removal/worktree-removal-table'
import type { RemoveWorktreeResult } from '../../../../shared/worktree/create-types'
import {
  WorktreeArchiveHookFailedError,
  type ArchiveHookOverride,
  type ArchiveHookSkipped
} from '#shared/worktree/removal/archive-hook-removal-gate'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { LocalProjectWorktreeGitOptions } from '../../../workspaces/execution-host/project-runtime-git-options'
import {
  getWorktreeSharedLinkPathsAsync,
  readWorktreeRemovalConfig
} from '../../../git/worktrees/content-paths/worktree-shared-directories'
import {
  assertNoUnshownChanges,
  forgetFailedScriptChanges,
  rememberFailedScriptChanges
} from '../../../workspaces/removal/unshown-worktree-changes'
import {
  runRegisteredArchiveHook,
  prepareRegisteredLocalWorktreeRemoval
} from '../../../workspaces/removal/registered-local-worktree-preflight'
import { cleanupRemovedWorktreePushTarget } from './runtime-worktree-push-target-cleanup'
export { cleanupRemovedWorktreePushTarget } from './runtime-worktree-push-target-cleanup'
import type { RuntimePreservedBranchCleanup } from '../../repositories/runtime-preserved-branch-cleanup'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { RuntimeWorktreeRemovalTarget } from '../catalog/runtime-worktree-selection'
import { assertRuntimeWorktreeRemovalInstanceUnchanged } from './runtime-worktree-removal-target'
import {
  removesInBackground,
  startBackgroundWorktreeRemoval,
  waitForPendingWorktreeRemoval,
  waitForWorktreeRemovalAcceptance
} from '../../../workspaces/removal/worktree-background-removal'
import { localBranchExists } from '../../../git/worktrees/removal/worktree-removal'
import {
  normalizeLocalBranchRef,
  type VerifiedMergedBranchHead
} from '../../../git/worktrees/worktree-operation-options'
import { finishAlreadyRemovedLocalWorktree } from '../../../workspaces/removal/already-removed-local-worktree'
import { runSerializedWorktreeRemovalAcceptance } from '../../../workspaces/removal/worktree-removal-acceptance-queue'
import { finishRuntimeLocalWorktreeRemoval } from './runtime-local-worktree-removal-finish'
import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { readWorktreeMetaForHost } from '../../../persistence/host-qualified-worktree-meta'
import {
  assertCompanionMembersCleanForRemoval,
  assertStoredWorktreeCompanionsClean
} from '../task-folder/project-worktree-companion-cleanup'
import type { CallerStopAcceptedFields } from './reply-before-caller-stop'

// Keep the removal's own warning (a detached HEAD's recovery command) beside an archive-skip one.
function withArchiveFields(
  result: RemoveWorktreeResult,
  fields: Partial<RemoveWorktreeResult>
): RemoveWorktreeResult {
  const warning = [fields.warning, result.warning].filter(Boolean).join(' ')
  return { ...result, ...fields, ...(warning ? { warning } : {}) }
}

/** Runs after the previous same-repo removal was accepted; see runSerializedWorktreeRemovalAcceptance. */
export function removeRuntimeRegisteredLocalWorktree(
  args: Parameters<typeof acceptRuntimeRegisteredLocalWorktreeRemoval>[0]
): Promise<RemoveWorktreeResult & { warning?: string }> {
  return runSerializedWorktreeRemovalAcceptance(
    args.repo.path,
    async ({ waited }): Promise<RemoveWorktreeResult & { warning?: string }> => {
      // Recheck after queue wait: another client may already have accepted this deletion.
      if (waitForPendingWorktreeRemoval(args.target.id, undefined, args.requestedDeleteBranch)) {
        await waitForWorktreeRemovalAcceptance(args.target.id)
        return { removing: true }
      }
      // Drop prelisted rows whenever this request waited behind another removal in the same repo.
      return acceptRuntimeRegisteredLocalWorktreeRemoval(
        waited ? { ...args, prelistedWorktrees: undefined } : args
      )
    }
  )
}

async function acceptRuntimeRegisteredLocalWorktreeRemoval(args: {
  repo: Repo
  target: RuntimeWorktreeRemovalTarget
  registeredWorktree: GitWorktreeInfo
  prelistedWorktrees?: readonly GitWorktreeInfo[]
  removedPushTarget: GitPushTarget | undefined
  store: RuntimeStore
  localOptions: LocalProjectWorktreeGitOptions
  hasLocalOptions: boolean
  force: boolean
  runHooks: boolean
  /** Hash of the shared archive script the user approved; any other content is refused. */
  approvedArchiveHash?: string
  /** Explicit waiver for a FAILED archive hook. Never implied by `force` — see #19334. */
  allowFailedArchiveHook: boolean
  allowUnverifiedPtyStop: boolean
  /** Refuses a checkout other than the one the person was shown. */
  assertShown: () => Promise<void>
  keepCompanionChanges?: boolean
  keepUncommittedChanges?: boolean
  deleteBranch: boolean
  backgroundBranchProof?: boolean
  verifiedMergedBranch?: VerifiedMergedBranchHead
  /** This removal archives the workspace rather than deleting it. */
  isArchive: boolean
  /** Legacy callers join accepted policy; explicit requests must match it. */
  requestedDeleteBranch?: boolean
  acquireWatcherRemoval: (path: string) => Promise<{ finish: (removed: boolean) => Promise<void> }>
  /** `accepted` is what an early reply to a caller inside the target reports (replyBeforeCallerStop). */
  stopPtys: (accepted?: CallerStopAcceptedFields) => Promise<void>
  /** Runs after every refusal and the teardown, before any checkout file is deleted. */
  beforeCheckoutDelete?: (worktree: GitWorktreeInfo) => Promise<void>
  retirePreservedBranch?: () => void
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
  const {
    hooks,
    assertArchiveApproved,
    archiveUnreadable,
    linkedPaths: initialLinks,
    archiveOnlyInCheckout
  } = await readWorktreeRemovalConfig(repo, canonicalPath)
  let warning: string | undefined
  // Archive refusal precedes refresh, preflights, PTY stop and Git deletion; failure must leave them untouched (#19334).
  let archiveHookOverride: ArchiveHookOverride | undefined
  let archiveHookRan = false
  let archiveHookSkipped: ArchiveHookSkipped | undefined
  const hostId = getRepoExecutionHostId(repo)
  const assertCompanionsClean = (): Promise<void> =>
    assertStoredWorktreeCompanionsClean(
      args.store,
      args.target.id,
      canonicalPath,
      args.force,
      hostId,
      args.allowUnverifiedPtyStop,
      args.keepCompanionChanges
    )
  const isCheckoutMissing = async (): Promise<boolean> =>
    (await nativeWindowsMarkerMissing(canonicalPath, localOptions)) ||
    (await isCheckoutMarkerAbsentForArchiveHook(canonicalPath, localOptions))
  const gitdir = args.target.checkoutGuard?.gitdir
  const unshownCheck = {
    path: canonicalPath,
    linkedPaths: initialLinks,
    options: localOptions,
    checkoutKey: gitdir && [hostId, args.target.id, gitdir].join('\0')
  }
  // A phone's refusal must not come only after the archive script has run; what the script writes may go.
  if (args.keepUncommittedChanges && !(await isCheckoutMissing())) {
    await assertNoUnshownChanges(unshownCheck, args.allowFailedArchiveHook)
  }
  if (args.keepCompanionChanges && args.runHooks && hooks?.scripts.archive) {
    const meta = readWorktreeMetaForHost(args.store, args.target.id, hostId)
    if (meta?.taskFolderMembers) {
      // The script may still make protected folders deletable, so those are checked after it.
      await assertCompanionMembersCleanForRemoval({
        members: meta.taskFolderMembers,
        taskFolderRoot: meta.taskFolderRoot,
        worktreeId: args.target.id,
        anchorCheckoutPath: canonicalPath,
        force: args.force,
        discardSubmoduleWork: args.allowUnverifiedPtyStop,
        checkForcedChanges: true
      })
    }
  }
  if (archiveUnreadable && args.runHooks && !(await isCheckoutMissing())) {
    assertArchiveApproved(args.approvedArchiveHash)
  }
  if (hooks?.scripts.archive) {
    if (!args.runHooks) {
      warning = `orca.yaml archive hook skipped for ${canonicalPath}; pass --run-hooks to run it.`
      console.warn(`[hooks] ${warning}`)
      archiveHookSkipped = { reason: 'skipped' }
    } else if (await isCheckoutMissing()) {
      archiveHookSkipped = { reason: 'checkout-missing' }
    } else {
      assertRuntimeWorktreeRemovalInstanceUnchanged(args.store, args.target)
      assertArchiveApproved(args.approvedArchiveHash)
      archiveHookOverride = await runRegisteredArchiveHook({
        registeredWorktree,
        repo,
        localOptions: args.hasLocalOptions ? localOptions : undefined,
        worktreeId: args.target.id,
        hooks,
        projectStore: args.store,
        checkoutGuard: args.target.checkoutGuard,
        verifyInstance: () =>
          assertRuntimeWorktreeRemovalInstanceUnchanged(args.store, args.target),
        allowFailure: args.allowFailedArchiveHook
      }).catch(async (error: unknown) => {
        if (args.keepUncommittedChanges && error instanceof WorktreeArchiveHookFailedError) {
          await rememberFailedScriptChanges(unshownCheck)
        }
        throw error
      })
      archiveHookRan = !archiveHookOverride
    }
  } else if (archiveOnlyInCheckout) {
    archiveHookSkipped = { reason: 'checkout-only' }
  }

  await assertCompanionsClean()
  const linkedPaths =
    archiveHookRan || archiveHookOverride
      ? await getWorktreeSharedLinkPathsAsync(repo, 'remove')
      : initialLinks
  const reuse =
    !args.isArchive &&
    !args.keepUncommittedChanges &&
    !(hooks?.scripts.archive && args.runHooks) &&
    !registeredWorktree.locked &&
    args.target.checkoutGuard?.gitdir
  const prepared = await prepareRegisteredLocalWorktreeRemoval({
    repo,
    registeredWorktree,
    force: args.force,
    discardSubmoduleWork: args.allowUnverifiedPtyStop === true,
    localOptions,
    hasLocalOptions: args.hasLocalOptions,
    checkoutGuard: args.target.checkoutGuard,
    linkedPaths,
    prelistedWorktrees: reuse ? args.prelistedWorktrees : undefined,
    canSkipLocked: !archiveHookRan && !archiveHookOverride,
    beforeUnlockCheck: archiveHookRan || archiveHookOverride ? args.assertShown : undefined
  })
  assertRuntimeWorktreeRemovalInstanceUnchanged(args.store, args.target)
  const acceptedFields = {
    ...(archiveHookOverride ? { archiveHookOverride } : {}),
    ...(archiveHookSkipped ? { archiveHookSkipped } : {}),
    ...(warning ? { warning } : {})
  }
  const settledArchiveFields = {
    ...acceptedFields,
    ...(archiveHookRan ? { archiveHookRan: true as const } : {})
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
      verifiedMergedBranch: args.verifiedMergedBranch,
      localOptions,
      acquireWatcherRemoval: args.acquireWatcherRemoval,
      teardown: async () => {
        await args.stopPtys(acceptedFields)
        await args.beforeCheckoutDelete?.(registeredWorktree)
        args.retirePreservedBranch?.()
      }
    })
    try {
      await cleanupRemovedWorktreePushTarget(args)
    } finally {
      clearFailedWorktreeRemovalRecord(args.target.id)
      await args.finishRemoval(result, true, registeredWorktree.head)
    }
    args.publish()
    return withArchiveFields(result, acceptedFields)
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
      await prepared.verifyUnlocked()
      await args.stopPtys(acceptedFields)
      if (args.beforeCheckoutDelete || args.retirePreservedBranch) {
        await guard.verify()
      }
      await args.beforeCheckoutDelete?.(refreshed)
      args.retirePreservedBranch?.()
      await removeLinkedPaths()
      accepted = true
      forgetFailedScriptChanges(unshownCheck)
    } finally {
      if (!accepted) {
        await gate.finish(false)
      }
    }
    const cleanupOptions = { ...localOptions, checkoutRootId: prepared.checkoutRootId }
    const runFinish = (stopSignal?: AbortSignal) =>
      finishRuntimeLocalWorktreeRemoval(
        { ...args, localOptions: cleanupOptions },
        refreshed,
        gate,
        stopSignal,
        () => prepared.verifyBeforeDelete(stopSignal),
        guard.markerOptions
      )
    if (!background) {
      const { result } = await runFinish()
      args.publish()
      return withArchiveFields(result, settledArchiveFields)
    }
    // After all refusals, detach slow Git deletion so request timeout cannot cancel it; clients follow the removing marker.
    void startBackgroundWorktreeRemoval({
      removal: {
        worktreeId: args.target.id,
        repoId: repo.id,
        repoPath: repo.path,
        worktree: refreshed,
        gitdir: guard.gitdir,
        checkoutRootId: prepared.checkoutRootId,
        deleteBranch: args.deleteBranch,
        force: args.force,
        ...(args.keepCompanionChanges ? { keepCompanionChanges: true } : {})
      },
      run: async (stopSignal) => {
        const { result, notifyRemoved } = await runFinish(stopSignal)
        if (notifyRemoved) {
          args.onRemoved()
        }
        return withArchiveFields(result, settledArchiveFields)
      },
      publish: () => args.publish(),
      admissionFailed: () => gate.finish(false)
    })
    await waitForWorktreeRemovalAcceptance(args.target.id)
    return { removing: true, ...acceptedFields }
  }
  return background ? worktreeRemovalLifetime.withPreparation(prepare) : prepare()
}

export type RuntimeLocalWorktreeRemovalFinishArgs = Pick<
  Parameters<typeof acceptRuntimeRegisteredLocalWorktreeRemoval>[0],
  | 'repo'
  | 'removedPushTarget'
  | 'store'
  | 'localOptions'
  | 'force'
  | 'deleteBranch'
  | 'backgroundBranchProof'
  | 'verifiedMergedBranch'
  | 'closeWatchers'
  | 'preserveBranchHead'
  | 'finishRemoval'
> & {
  target: Pick<RuntimeWorktreeRemovalTarget, 'id' | 'instanceId'>
  allowUnverifiedPtyStop?: boolean
  beforeCompanionDelete?: (path: string) => Promise<void>
  keepCompanionChanges?: boolean
}
