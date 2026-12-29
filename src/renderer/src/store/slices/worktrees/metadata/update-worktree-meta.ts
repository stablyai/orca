import {
  hasExplicitWorkspaceReviewSelection,
  getWorkspaceReviewPersistenceUpdates,
  getWorkspaceReviewRefreshHints
} from './workspace-attachment-review-selection'
import {
  getWorkspaceAttachments,
  normalizeWorkspaceAttachmentUpdate
} from '../../../../../../shared/workspace-attachments/workspace-attachments'
import { translate } from '@/i18n/i18n'
import { isPositiveHostedReviewNumber } from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import { parseWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { getRepoIdFromWorktreeId } from '../../../../../../shared/worktree/id'
import {
  findKnownWorktreeById,
  getFolderWorkspaceMetaUpdates
} from '../listing/detected-worktree-meta'
import {
  bumpHostedReviewLinkMutationGeneration,
  hasHostedReviewLinkUpdates
} from './hosted-review-link-mutation'
import { resolveGitHubReviewPushTarget } from './hosted-review-push-target'
import {
  persistWorktreeMeta,
  relocateWorktreeStatus,
  savedStatus,
  withPendingStatusWrite
} from './worktree-meta-persist'
import { buildWorktreeMetaStateUpdate } from './worktree-meta-state-update'
import {
  branchNameOf,
  planWorktreeMetaUpdate,
  type WorktreeMetaUpdatePlan
} from './worktree-meta-update-plan'
import { withPendingSidebarRowWrites } from '@/store/workspaces/sidebar-feed/sidebar-pending-layer'
import { isRuntimeSelectorNotFoundError } from '../listing/runtime-worktree-rpc-errors'
import { hostRouteForWorktreeOwner } from '../listing/worktree-owner-target'
import {
  captureHostIdentityFence,
  isHostIdentityFenceCurrent
} from '@/runtime/rpc/environment-revisions/host-identity-fence'
import {
  runtimeTargetForWorkspaceOwner,
  type WorkspaceOwnerRef
} from '@/lib/workspace/ownership/resolve-owner'
import { hasUniqueIndexedRepositoryHost } from '@/lib/workspace/ownership/repository-owner-index'
import {
  getRepoExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { errorMessage } from '../../../../../../shared/errors/error-message'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { WorktreeSlice } from '../worktree-slice-contract'
import type { AppState, AppStoreGet, AppStoreSet } from '../../../types'

export function createUpdateWorktreeMeta(
  set: AppStoreSet,
  get: AppStoreGet
): WorktreeSlice['updateWorktreeMeta'] {
  const update: WorktreeSlice['updateWorktreeMeta'] = async (worktreeId, updates, options) => {
    const {
      shouldApply,
      relocationRuntimeId,
      relocationId,
      suppressHostedReviewRefresh,
      executionHostId: requestedHost
    } = options ?? {}
    const existingWorktree = findKnownWorktreeById(get(), worktreeId, requestedHost)
    const executionHostId =
      requestedHost ??
      existingWorktree?.hostId ??
      (get().settings?.activeRuntimeEnvironmentId ? undefined : 'local')
    if (shouldApply && !shouldApply(existingWorktree)) {
      return { ok: true }
    }
    const mutation = withAttachmentBase(updates, existingWorktree)
    const guardedStatus =
      shouldApply && Object.keys(updates).length === 1 ? mutation.workspaceStatus : undefined
    const workspaceScope = parseWorkspaceKey(worktreeId)
    if (workspaceScope?.type === 'folder') {
      return updateFolderMeta(
        get,
        workspaceScope.folderWorkspaceId,
        mutation,
        mutation.workspaceStatus === undefined ? executionHostId : requestedHost,
        guardedStatus ? existingWorktree?.workspaceStatus : undefined,
        relocationRuntimeId,
        relocationId
      )
    }
    const lookup = linkedPullRequestLookup(get(), existingWorktree, mutation, {
      workspaceId: worktreeId,
      ...(executionHostId ? { hostId: executionHostId } : {})
    })
    const linkedPullRequest = lookup && {
      prNumber: lookup.prNumber,
      branch: branchNameOf(lookup.worktree),
      pushTarget: await resolveGitHubReviewPushTarget(
        lookup.owner,
        lookup.worktree.repoId,
        lookup.prNumber
      )
    }
    const worktree = get().getKnownWorktreeById(worktreeId, executionHostId)
    if (shouldApply && !shouldApply(worktree)) {
      return { ok: true }
    }
    const plan = planWorktreeMetaUpdate({
      worktree,
      mutation,
      linkedPullRequest,
      repos: get().repos,
      now: Date.now()
    })

    // A pending drag is not evidence that a recovered removal can be retired.
    const showOnlyOnceSaved =
      mutation.workspaceStatus !== undefined ||
      (mutation.firstAgentMessageRenameError === null && mutation.displayName === undefined)
    let didApply = false
    const applyPlan = (s: AppState) => {
      if (shouldApply && !shouldApply(findKnownWorktreeById(s, worktreeId, executionHostId))) {
        return s
      }
      if (
        mutation.workspaceStatus !== undefined &&
        !canApplyStatus(
          s.getKnownWorktreeById(worktreeId, executionHostId),
          worktree,
          plan.updates.workspaceStatusRevision
        )
      ) {
        return s
      }
      didApply = true
      return buildWorktreeMetaStateUpdate(s, { worktreeId, executionHostId, ...plan })
    }
    if (!showOnlyOnceSaved) {
      set(applyPlan)
      if (shouldApply && !didApply) {
        return { ok: true }
      }
    } else if (mutation.workspaceStatus !== undefined && 'manualOrder' in mutation) {
      // Apply the rank once, like a standalone reorder. A later drag can supersede it before status saves.
      set((s) =>
        buildWorktreeMetaStateUpdate(s, {
          worktreeId,
          executionHostId,
          updates: { manualOrder: mutation.manualOrder }
        })
      )
    }
    if (hasHostedReviewLinkUpdates(plan.updates)) {
      bumpHostedReviewLinkMutationGeneration(worktreeId, worktree)
    }

    try {
      const route = hostRouteForWorktreeOwner(get(), worktreeId, executionHostId)
      const { target } = route
      const fence =
        mutation.workspaceStatus !== undefined ? captureHostIdentityFence(route) : undefined
      if (guardedStatus) {
        const status = await relocateWorktreeStatus(
          target,
          worktree,
          executionHostId,
          guardedStatus,
          relocationRuntimeId,
          relocationId
        )
        if (status === undefined) {
          return await refreshReplacedWorktree(get, worktreeId, executionHostId)
        }
        Object.assign(plan.updates, status)
      } else {
        const saved = await persistWorktreeMeta(
          target,
          worktreeId,
          getWorkspaceReviewPersistenceUpdates(mutation, plan.updates),
          executionHostId,
          worktree?.identity?.key
        )
        if (mutation.workspaceStatus !== undefined) {
          delete plan.updates.manualOrder
          Object.assign(plan.updates, confirmedStatus(saved, worktree, mutation.workspaceStatus))
        }
      }
      if (fence && !isHostIdentityFenceCurrent(fence)) {
        return {
          ok: false,
          error: translate(
            'sidebar.workspaceChangeNotSaved',
            "Couldn't save the change. Try again."
          )
        }
      }
      if (showOnlyOnceSaved) {
        set(applyPlan)
      }
      if (!suppressHostedReviewRefresh) {
        refreshHostedReview(get, plan, worktree)
      }
    } catch (err) {
      return handlePersistenceFailure(get, worktreeId, executionHostId, !!guardedStatus, err)
    }
    return { ok: true }
  }
  return (worktreeId, updates, options) => {
    const run = () => update(worktreeId, updates, options)
    if (options?.shouldApply) {
      return run()
    }
    const owner = () => options?.executionHostId ?? findKnownWorktreeById(get(), worktreeId)?.hostId
    const save = () =>
      withPendingSidebarRowWrites(() => [{ worktreeId, updates, executionHostId: owner() }], run)
    return updates.workspaceStatus !== undefined
      ? withPendingStatusWrite({ worktreeId, executionHostId: owner() }, save)
      : save()
  }
}

type WorktreeMetaMutation = Parameters<WorktreeSlice['updateWorktreeMeta']>[1]

function canApplyStatus(
  current: Worktree | undefined,
  source: Worktree | undefined,
  revision?: number
) {
  return (
    current?.instanceId === source?.instanceId &&
    current?.createdAt === source?.createdAt &&
    current?.identity?.key === source?.identity?.key &&
    (current?.workspaceStatusRevision ?? 0) <= (revision ?? 0)
  )
}

function confirmedStatus(
  saved: Worktree | null | undefined,
  source: Worktree | undefined,
  status: string
) {
  if (
    !saved ||
    saved.workspaceStatus !== status ||
    (source?.instanceId && saved.instanceId !== source.instanceId)
  ) {
    throw new Error(
      translate('sidebar.workspaceChangeNotSaved', "Couldn't save the change. Try again.")
    )
  }
  return savedStatus(saved)
}

async function handlePersistenceFailure(
  get: AppStoreGet,
  worktreeId: string,
  executionHostId: ExecutionHostId | undefined,
  relocating: boolean,
  err: unknown
): ReturnType<WorktreeSlice['updateWorktreeMeta']> {
  const repoId = getRepoIdFromWorktreeId(worktreeId)
  if (isRuntimeSelectorNotFoundError(err)) {
    if (relocating) {
      await get().fetchWorktrees(repoId, { executionHostId, forceFresh: true })
    } else {
      void get().fetchWorktrees(repoId, { executionHostId })
    }
    return {
      ok: false,
      error: translate(
        'auto.store.slices.worktrees.c6cf133786',
        'This workspace is no longer available.'
      )
    }
  }
  console.error('Failed to update worktree meta:', err)
  if (!relocating) {
    void get().fetchWorktrees(repoId, { executionHostId })
  }
  return { ok: false, error: errorMessage(err) }
}

async function refreshReplacedWorktree(
  get: AppStoreGet,
  worktreeId: string,
  executionHostId?: ExecutionHostId
): ReturnType<WorktreeSlice['updateWorktreeMeta']> {
  const refreshed = await get().fetchWorktrees(getRepoIdFromWorktreeId(worktreeId), {
    executionHostId,
    forceFresh: true,
    requireAuthoritative: true
  })
  return refreshed
    ? { ok: true }
    : {
        ok: false,
        error: translate(
          'worktree.nestedRemoval.refreshFailed',
          'Could not refresh the workspace list'
        )
      }
}

/** Records the attachments an edit started from, so the host can merge it with other edits. */
function withAttachmentBase(
  updates: WorktreeMetaMutation,
  worktree: Worktree | undefined
): WorktreeMetaMutation {
  return updates.linkedItems === undefined
    ? updates
    : {
        ...updates,
        linkedItems: updates.linkedItems,
        linkedItemsBase: updates.linkedItemsBase ?? getWorkspaceAttachments(worktree),
        linkedItemsSelectionChanged:
          updates.linkedItemsSelectionChanged ?? hasExplicitWorkspaceReviewSelection(updates)
      }
}

async function updateFolderMeta(
  get: AppStoreGet,
  folderWorkspaceId: string,
  mutation: WorktreeMetaMutation,
  executionHostId: ExecutionHostId | undefined,
  previousStatus?: string,
  relocationRuntimeId?: string,
  relocationId?: string
): ReturnType<WorktreeSlice['updateWorktreeMeta']> {
  const folderUpdates = getFolderWorkspaceMetaUpdates(mutation)
  if (Object.keys(folderUpdates).length === 0) {
    return { ok: true }
  }
  try {
    // Rejected folder updates revert optimistic state; report failure or the dialog closes on an undone save.
    const updated = await get().updateFolderWorkspace(folderWorkspaceId, folderUpdates, {
      executionHostId,
      previousStatus,
      relocationRuntimeId,
      relocationId
    })
    return updated
      ? { ok: true }
      : {
          ok: false,
          error: translate(
            'auto.store.slices.worktrees.a17f4d2e93',
            'Could not update this workspace.'
          )
        }
  } catch (err) {
    console.error('Failed to update folder workspace meta:', err)
    return { ok: false, error: errorMessage(err) }
  }
}

/** Manual PR linking supplies only the number; the head branch must be looked up so Push targets it. */
function linkedPullRequestLookup(
  state: AppState,
  worktree: Worktree | undefined,
  mutation: WorktreeMetaMutation,
  workspace: WorkspaceOwnerRef
): { owner: RuntimeClientTarget; worktree: Worktree; prNumber: number } | null {
  const requested = normalizeWorkspaceAttachmentUpdate(worktree, mutation)
  if (
    !worktree ||
    worktree.pushTarget ||
    requested.pushTarget !== undefined ||
    !isPositiveHostedReviewNumber(requested.linkedPR)
  ) {
    return null
  }
  // Why: an ambiguous owner must not throw past the update's { ok, error } contract — skip the lookup instead.
  const owner = runtimeTargetForWorkspaceOwner(state, workspace)
  return owner && { owner, worktree, prNumber: requested.linkedPR }
}

function refreshHostedReview(
  get: AppStoreGet,
  { updates, reviewRepo, reviewBranch }: WorktreeMetaUpdatePlan,
  worktree: Worktree | undefined
): void {
  if (!reviewRepo || !reviewBranch) {
    return
  }
  const repoOwnerExecutionHostId = getRepoExecutionHostId(reviewRepo)
  const state = get()
  if (
    !hasUniqueIndexedRepositoryHost(state.repos, reviewRepo.id, repoOwnerExecutionHostId) ||
    typeof state.fetchHostedReviewForBranch !== 'function'
  ) {
    return
  }
  // Why: refetch against post-update links so a cache entry from the previous provider link can't keep showing the removed review.
  void state.fetchHostedReviewForBranch(reviewRepo.path, reviewBranch, {
    repoId: reviewRepo.id,
    repoOwnerExecutionHostId,
    ...getWorkspaceReviewRefreshHints(updates, worktree),
    currentHeadOid: worktree?.head ?? null,
    force: true
  })
}
