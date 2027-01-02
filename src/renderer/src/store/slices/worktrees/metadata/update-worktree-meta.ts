import {
  hasExplicitWorkspaceReviewSelection,
  getWorkspaceReviewPersistenceUpdates,
  getWorkspaceReviewRefreshHints
} from './workspace-attachment-review-selection'
import {
  getWorkspaceAttachments,
  normalizeWorkspaceAttachmentUpdate
} from '#shared/workspace-attachments/workspace-attachments'
import { translate } from '@/i18n/i18n'
import { isPositiveHostedReviewNumber } from '#shared/source-control/hosted-review/hosted-review-contracts'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import {
  findKnownWorktreeById,
  getFolderWorkspaceMetaUpdates
} from '../listing/detected-worktree-meta'
import {
  bumpHostedReviewLinkMutationGeneration,
  getHostedReviewLinkMutationGeneration,
  getHostedReviewLinkUpdates,
  hasHostedReviewLinkUpdates
} from './hosted-review-link-mutation'
import { linksNewHostedReview } from '#shared/worktree/hosted-review/hosted-review-links'
import { savedHostedReviewOwner } from '#shared/worktree/hosted-review/hosted-review-branch-ownership'
import { resolveGitHubReviewPushTarget } from './hosted-review-push-target'
import { beginRowWrite, endRowWrite, failRowWrite } from './unsaved-row-writes'
import { persistWorktreeMeta } from './worktree-meta-persist'
import { buildWorktreeMetaStateUpdate } from './worktree-meta-state-update'
import {
  branchNameOf,
  planWorktreeMetaUpdate,
  type WorktreeMetaUpdatePlan
} from './worktree-meta-update-plan'
import { withPendingSidebarRowWrites } from '@/store/workspaces/sidebar-feed/sidebar-pending-layer'
import { isRuntimeSelectorNotFoundError } from '../listing/runtime-worktree-rpc-errors'
import { runtimeTargetForWorktreeOwner } from '../listing/worktree-owner-target'
import {
  runtimeTargetForWorkspaceOwner,
  type WorkspaceOwnerRef
} from '@/lib/workspace/ownership/resolve-owner'
import { hasUniqueIndexedRepositoryHost } from '@/lib/workspace/ownership/repository-owner-index'
import {
  getRepoExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { errorMessage } from '#shared/errors/error-message'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import type { WorktreeMeta } from '#shared/worktree/meta-types'
import type { Worktree } from '#shared/worktree/types'
import type { WorktreeSlice } from '../worktree-slice-contract'
import type { AppState, AppStoreGet, AppStoreSet } from '../../../types'

export function createUpdateWorktreeMeta(
  set: AppStoreSet,
  get: AppStoreGet
): WorktreeSlice['updateWorktreeMeta'] {
  const update: WorktreeSlice['updateWorktreeMeta'] = async (worktreeId, updates, options) => {
    const shouldApply = options?.shouldApply
    const existingWorktree = findKnownWorktreeById(get(), worktreeId, options?.executionHostId)
    const executionHostId =
      options?.executionHostId ??
      existingWorktree?.hostId ??
      (get().settings?.activeRuntimeEnvironmentId ? undefined : 'local')
    if (shouldApply && !shouldApply(existingWorktree)) {
      return { ok: true }
    }
    const mutation = withAttachmentBase(updates, existingWorktree)
    const workspaceScope = parseWorkspaceKey(worktreeId)
    if (workspaceScope?.type === 'folder') {
      return updateFolderMeta(get, workspaceScope.folderWorkspaceId, mutation, executionHostId)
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

    // A new link waits for its save, as only the host knows the branch it belongs to.
    const linksReview = worktree !== undefined && linksNewHostedReview(plan.updates, worktree)
    let shown = linksReview
      ? { updates: pickFields(plan.updates, (key) => !isLinkField(key)) }
      : plan
    // A failed save must leave the error visible even when the recovery fetch also fails.
    const showOnlyOnceSaved =
      mutation.firstAgentMessageRenameError === null && mutation.displayName === undefined
    let didApply = false
    const applyShown = (s: AppState) => {
      if (shouldApply && !shouldApply(findKnownWorktreeById(s, worktreeId, executionHostId))) {
        return s
      }
      didApply = true
      return buildWorktreeMetaStateUpdate(s, { worktreeId, executionHostId, ...shown })
    }
    const before = get()
    if (linksReview || !showOnlyOnceSaved) {
      set(applyShown)
      if (shouldApply && !didApply) {
        return { ok: true }
      }
    }
    if (hasHostedReviewLinkUpdates(plan.updates)) {
      bumpHostedReviewLinkMutationGeneration(worktreeId, worktree)
    }
    const linkGeneration = getHostedReviewLinkMutationGeneration(worktreeId)
    const rowWrite = shouldApply
      ? null
      : beginRowWrite(before, { worktreeId, updates: plan.updates, executionHostId })

    try {
      const target = runtimeTargetForWorktreeOwner(get(), worktreeId, executionHostId)
      const saved = await persistWorktreeMeta(
        target,
        worktreeId,
        getWorkspaceReviewPersistenceUpdates(mutation, plan.updates),
        executionHostId ?? existingWorktree?.hostId,
        worktree?.identity?.key,
        linksReview
      )
      if (linksReview && saved === null) {
        throw new Error(workspaceNotUpdatedMessage())
      }
      endRowWrite(rowWrite, true)
      if (linksReview) {
        if (getHostedReviewLinkMutationGeneration(worktreeId) !== linkGeneration) {
          // Edited again meanwhile, so this answer may be out of date.
          void get().fetchWorktrees(getRepoIdFromWorktreeId(worktreeId), {
            forceFresh: true,
            executionHostId:
              target.kind === 'environment'
                ? toRuntimeExecutionHostId(target.environmentId)
                : executionHostId
          })
          return { ok: true }
        }
        const updates = {
          reviewLinkBranch: undefined,
          ...pickFields(plan.updates, isLinkField),
          ...(saved ? getHostedReviewLinkUpdates(saved) : {})
        }
        const reviewBranch = savedHostedReviewOwner(updates)?.branch ?? plan.reviewBranch
        shown = { ...plan, updates, reviewBranch }
        // A branch switch seen during the save cleared the previous review, not this one.
        bumpHostedReviewLinkMutationGeneration(worktreeId, worktree)
      }
      if (linksReview || showOnlyOnceSaved) {
        set(applyShown)
      }
      if (!options?.suppressHostedReviewRefresh) {
        refreshHostedReview(get, { ...plan, ...shown }, worktree)
      }
    } catch (err) {
      if (isRuntimeSelectorNotFoundError(err)) {
        endRowWrite(rowWrite, false)
        void get().fetchWorktrees(getRepoIdFromWorktreeId(worktreeId))
        return {
          ok: false,
          error: translate(
            'auto.store.slices.worktrees.c6cf133786',
            'This workspace is no longer available.'
          )
        }
      }
      console.error('Failed to update worktree meta:', err)
      // The refetch can fail too; it runs after the undo to show a write that landed despite an error.
      const undo = failRowWrite(get(), rowWrite)
      if (undo) {
        set((s) => buildWorktreeMetaStateUpdate(s, undo))
      }
      void get().fetchWorktrees(getRepoIdFromWorktreeId(worktreeId))
      // Report failure so callers do not close on an undone save.
      return { ok: false, error: errorMessage(err) }
    }
    return { ok: true }
  }
  // A conditional write may not apply, so only an unconditional one shows ahead of main.
  return (worktreeId, updates, options) =>
    options?.shouldApply
      ? update(worktreeId, updates, options)
      : withPendingSidebarRowWrites(
          () => [
            {
              worktreeId,
              updates,
              executionHostId:
                options?.executionHostId ?? findKnownWorktreeById(get(), worktreeId)?.hostId
            }
          ],
          () => update(worktreeId, updates, options)
        )
}

const isLinkField = (key: string): boolean =>
  key.startsWith('linked') || ['pushTarget', 'suppressedGitHubPR', 'reviewLinkBranch'].includes(key)

function pickFields(updates: Partial<WorktreeMeta>, pick: (key: string) => boolean) {
  return Object.fromEntries(Object.entries(updates).filter(([key]) => pick(key)))
}

function workspaceNotUpdatedMessage(): string {
  return translate('auto.store.slices.worktrees.a17f4d2e93', 'Could not update this workspace.')
}

type WorktreeMetaMutation = Parameters<WorktreeSlice['updateWorktreeMeta']>[1]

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
  executionHostId: ExecutionHostId | undefined
): ReturnType<WorktreeSlice['updateWorktreeMeta']> {
  const folderUpdates = getFolderWorkspaceMetaUpdates(mutation)
  if (Object.keys(folderUpdates).length === 0) {
    return { ok: true }
  }
  try {
    // Rejected folder updates revert optimistic state; report failure or the dialog closes on an undone save.
    const updated = await get().updateFolderWorkspace(folderWorkspaceId, folderUpdates, {
      executionHostId
    })
    return updated ? { ok: true } : { ok: false, error: workspaceNotUpdatedMessage() }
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
    currentHeadOid: worktree && branchNameOf(worktree) === reviewBranch ? worktree.head : null,
    force: true
  })
}
