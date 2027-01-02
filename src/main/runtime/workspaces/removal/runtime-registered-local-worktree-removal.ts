import { open, type FileHandle } from 'node:fs/promises'
import { join } from 'node:path'
import { track } from '../../../telemetry/client'
import { resolveUnattendedArchiveHook } from '../../../workspace-hooks/created-worktree-setup-trust'
import { isFolderRepo } from '#shared/repository/repo-kind'
import { differentCheckoutAtPathError } from '#shared/worktree/removal/removal'
import { isWslPath } from '../../../wsl/filesystem/unc-path-access'
import { worktreeRemovalLifetime } from '../../../workspaces/removal/worktree-removal-lifetime'
import type { GitPushTarget, GitWorktreeInfo } from '../../../../shared/worktree/types'
import { nativeWindowsMarkerMissing } from '../../../git/worktrees/removal/windows-worktree-removal'
import { isCheckoutMarkerAbsentForArchiveHook } from '../../../workspaces/removal/worktree-removal-gitdir-identity'
import { clearFailedWorktreeRemovalRecord } from '../../../workspaces/removal/worktree-removal-table'
import type { RemoveWorktreeResult } from '../../../../shared/worktree/create-types'
import {
  describeArchiveHookVerdict,
  WorktreeArchiveHookFailedError,
  type ArchiveHookOverride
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
import { readMountPoints } from '../../../filesystem/undeletable-folder'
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
import { assertStoredWorktreeCompanionsClean } from '../task-folder/project-worktree-companion-cleanup'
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

type RegisteredRemoval = {
  repo: Repo
  target: RuntimeWorktreeRemovalTarget
  registeredWorktree: GitWorktreeInfo
  prelistedWorktrees?: readonly GitWorktreeInfo[]
  removedPushTarget: GitPushTarget | undefined
  store: RuntimeStore
  localOptions: LocalProjectWorktreeGitOptions
  hasLocalOptions: boolean
  force: boolean
  autoArchive?: boolean
  runHooks: boolean
  /** Hash of the shared archive script the user approved; any other content is refused. */
  approvedArchiveHash?: string
  /** Explicit waiver for a FAILED archive hook. Never implied by `force` — see #19334. */
  allowFailedArchiveHook: boolean
  allowUnverifiedPtyStop: boolean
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
}

async function runRemovalArchive(args: RegisteredRemoval) {
  const { registeredWorktree, localOptions } = args
  const repo = args.autoArchive
    ? { ...args.repo, hookSettings: structuredClone(args.repo.hookSettings) }
    : args.repo
  const canonicalPath = registeredWorktree.path
  const {
    archiveFile,
    hooks,
    assertArchiveApproved,
    archiveUnreadable,
    linkedPaths: initialLinks,
    archiveOnlyInCheckout
  } = await readWorktreeRemovalConfig(repo, canonicalPath)
  // Archive refusal precedes refresh, preflights, PTY stop and Git deletion; failure must leave them untouched (#19334).
  let archiveHookOverride: ArchiveHookOverride | undefined
  let archiveHookRan = false
  let heldMarker: FileHandle | undefined
  const close = async () => heldMarker?.close().catch(() => {})
  const hostId = getRepoExecutionHostId(repo)
  const skipReason = args.autoArchive && resolveUnattendedArchiveHook(repo, archiveFile, args.store)
  const fields: CallerStopAcceptedFields = skipReason
    ? { archiveHookSkipped: { reason: skipReason } }
    : {}
  const run = args.runHooks || (args.autoArchive && !skipReason)
  const local = repo.hookSettings?.scripts.archive
  const policy = repo.hookSettings?.commandSourcePolicy
  const assertCompanionsClean = (
    beforeArchive = false,
    mounts?: Promise<string[]>
  ): Promise<void> =>
    assertStoredWorktreeCompanionsClean(
      args.store,
      args.target.id,
      canonicalPath,
      args.force,
      hostId,
      args.allowUnverifiedPtyStop,
      { checkForcedChanges: args.keepCompanionChanges, beforeArchive, mounts }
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
    await assertNoUnshownChanges(
      unshownCheck,
      args.allowFailedArchiveHook,
      Boolean(run && hooks?.scripts.archive)
    )
  }
  if (args.keepCompanionChanges && run && hooks?.scripts.archive) {
    await assertCompanionsClean(true)
  }
  if (archiveUnreadable && args.runHooks && !(await isCheckoutMissing())) {
    assertArchiveApproved(args.approvedArchiveHash)
  }
  if (hooks?.scripts.archive && !fields.archiveHookSkipped) {
    if (!run) {
      fields.warning = `orca.yaml archive hook skipped for ${canonicalPath}; pass --run-hooks to run it.`
      console.warn(`[hooks] ${fields.warning}`)
      fields.archiveHookSkipped = { reason: 'skipped' }
    } else if (await isCheckoutMissing()) {
      fields.archiveHookSkipped = { reason: 'checkout-missing' }
    } else {
      assertRuntimeWorktreeRemovalInstanceUnchanged(args.store, args.target)
      assertArchiveApproved(args.approvedArchiveHash)
      if (args.autoArchive && !args.force) {
        await assertCompanionsClean(true)
        const checked = await prepareRegisteredLocalWorktreeRemoval({
          ...args,
          checkoutGuard: args.target.checkoutGuard,
          validatedRow: args.prelistedWorktrees && registeredWorktree,
          beforeArchive: true,
          linkedPaths: initialLinks
        })
        if (!checked) {
          throw differentCheckoutAtPathError(canonicalPath)
        }
      }
      const revoked = new Error('Archive approval revoked')
      // While open, its inode cannot pass to a checkout put here meanwhile. NTFS does not reuse them.
      if (process.platform !== 'win32' || isWslPath(canonicalPath)) {
        heldMarker = await open(join(canonicalPath, '.git')).catch(() => undefined)
      }
      archiveHookOverride = await runRegisteredArchiveHook({
        registeredWorktree,
        repo,
        localOptions: args.hasLocalOptions ? localOptions : undefined,
        worktreeId: args.target.id,
        hooks,
        projectStore: args.store,
        checkoutGuard: args.target.checkoutGuard,
        onNonBlockingFailure: args.autoArchive
          ? (failure) => {
              fields.archiveHookFailed = failure
            }
          : undefined,
        verifyInstance: () => {
          assertRuntimeWorktreeRemovalInstanceUnchanged(args.store, args.target)
          if (!args.autoArchive) {
            return
          }
          const owner = args.store.getRepoForHost(repo.id, hostId)
          if (!owner || owner.path !== repo.path || isFolderRepo(owner)) {
            throw differentCheckoutAtPathError(canonicalPath)
          }
          const current = owner.hookSettings
          const reason =
            current?.scripts.archive !== local || current?.commandSourcePolicy !== policy
              ? 'settings-changed'
              : resolveUnattendedArchiveHook(owner, archiveFile, args.store)
          if (reason) {
            fields.archiveHookSkipped = { reason }
            throw revoked
          }
        },
        allowFailure: args.allowFailedArchiveHook
      }).catch(async (error: unknown) => {
        if (error === revoked) {
          return undefined
        }
        await close()
        if (args.keepUncommittedChanges && error instanceof WorktreeArchiveHookFailedError) {
          await rememberFailedScriptChanges(unshownCheck)
        }
        throw error
      })
      archiveHookRan =
        !archiveHookOverride && !fields.archiveHookSkipped && !fields.archiveHookFailed
    }
  } else if (archiveOnlyInCheckout && !fields.archiveHookSkipped) {
    fields.archiveHookSkipped = { reason: 'checkout-only' }
  }

  const attempted = Boolean(archiveHookRan || archiveHookOverride || fields.archiveHookFailed)
  if (args.autoArchive && archiveHookRan) {
    fields.archiveHookRan = true
  }
  if (archiveHookOverride) {
    fields.archiveHookOverride = archiveHookOverride
  }
  const refresh = run && !!hooks?.scripts.archive
  return { attempted, refresh, assertCompanionsClean, unshownCheck, fields, archiveHookRan, close }
}

async function acceptRuntimeRegisteredLocalWorktreeRemoval(
  args: RegisteredRemoval
): Promise<RemoveWorktreeResult> {
  const archive = await runRemovalArchive(args)
  const report = (error: unknown): never => {
    if (archive.attempted && error instanceof Error) {
      const failure = archive.fields.archiveHookFailed ?? archive.fields.archiveHookOverride
      error.message += failure
        ? `\nArchive script failed: ${describeArchiveHookVerdict(failure)}.`
        : '\nThe archive script already ran.'
    }
    throw error
  }
  return finishAfterArchive(args, archive, report).catch(report).finally(archive.close)
}

async function finishAfterArchive(
  args: RegisteredRemoval,
  archive: Awaited<ReturnType<typeof runRemovalArchive>>,
  report: (error: unknown) => never
): Promise<RemoveWorktreeResult> {
  const { repo, registeredWorktree, localOptions } = args
  const canonicalPath = registeredWorktree.path
  const { attempted, unshownCheck, fields, archiveHookRan } = archive
  const reason = fields.archiveHookSkipped?.reason
  if (args.autoArchive && (attempted || reason)) {
    const unapproved = reason === 'not-approved' || reason === 'changed-since-approval'
    const skipped = reason === 'unreadable' ? reason : unapproved ? 'unapproved' : 'unavailable'
    const outcome = reason ? skipped : fields.archiveHookFailed ? 'failed' : 'ran'
    track('cli_archive_hook_outcome', { outcome })
  }
  const mounts = readMountPoints()
  await archive.assertCompanionsClean(false, mounts)
  const linkedPaths = attempted
    ? await getWorktreeSharedLinkPathsAsync(repo, 'remove')
    : unshownCheck.linkedPaths
  const reuse =
    !args.isArchive &&
    !args.keepUncommittedChanges &&
    !archive.refresh &&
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
    mounts,
    prelistedWorktrees: reuse ? args.prelistedWorktrees : undefined,
    canSkipLocked: !attempted
  })
  await archive.close()
  assertRuntimeWorktreeRemovalInstanceUnchanged(args.store, args.target)
  const settledArchiveFields = {
    ...fields,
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
        await args.stopPtys(fields)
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
    return withArchiveFields(result, fields)
  }
  const { refreshed, guard, removeLinkedPaths } = prepared
  if (args.isArchive && guard.markerOptions.forbidAnyMarker) {
    throw new Error('Only a linked Git worktree that is still on disk can be archived.')
  }

  const background = removesInBackground(canonicalPath, localOptions)
  const prepare = async (): Promise<RemoveWorktreeResult> => {
    const gate = prepared.restoreLinksOnRefusal(await args.acquireWatcherRemoval(canonicalPath))
    let accepted = false
    try {
      await prepared.verifyUnlocked()
      await args.stopPtys(fields)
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
        const { result, notifyRemoved } = await runFinish(stopSignal).catch(report)
        if (notifyRemoved) {
          args.onRemoved()
        }
        return withArchiveFields(result, settledArchiveFields)
      },
      publish: () => args.publish(),
      admissionFailed: () => gate.finish(false)
    })
    await waitForWorktreeRemovalAcceptance(args.target.id)
    return { removing: true, ...fields }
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
