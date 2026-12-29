import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { resolveEditorOpenTargetGroupId } from '@/store/slices/editor/tabs/editor-open-target-group'
import { gitGraphScope } from './graph/git-graph-tab'
import { findIndexedRepoOwnerForHost } from '../workspace/ownership/repo-owner-index'
import { captureWorktreeOperationGenerationGuard } from '../workspace/ownership/worktree-operation-generation'
import { getRuntimeGitStatus } from '@/runtime/source-control/git/runtime-git-status-client'
import { getRuntimeGitBranchCompare } from '@/runtime/source-control/git/runtime-git-diff-client'
import { getRuntimeRepoBaseRefDefault } from '@/runtime/source-control/references/runtime-repo-client'
import { getHostedReviewCacheKey } from '@/store/slices/hosted-review/hosted-review-cache-identity'
import { isStaleMergedGitHubReviewForHead } from '@/store/slices/hosted-review/hosted-review-cache-state'
import { getGitHubPRCacheKey } from '../../../../shared/github/cache/github-cache-key'
import { isGitHubPRSuppressed } from '../../../../shared/worktree/hosted-review/github-pr-suppression'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../shared/identifiers/non-secure-context-uuid'
import {
  resolveSourceControlBaseRef,
  resolveSourceControlCompareBaseRef
} from '../../../../shared/source-control/decisions/source-control-base-ref-resolution'
import type { GitStatusResult } from '../../../../shared/git/status/git-status-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../shared/worktree/types'

const pendingOpens = new Map<string, symbol>()
const latestOpens = new Map<string, symbol>()

function reviewBaseRef(repo: Repo, worktree: Worktree, status: GitStatusResult) {
  const state = useAppStore.getState()
  const branch = status.branch ?? worktree.branch
  if (!branch) {
    return undefined
  }
  const github =
    state.prCache[
      getGitHubPRCacheKey(
        repo.path,
        repo.id,
        branch,
        null,
        repo.connectionId,
        repo.executionHostId,
        true
      )
    ]?.data
  const hosted =
    state.hostedReviewCache[
      getHostedReviewCacheKey(
        repo.path,
        branch,
        null,
        repo.id,
        repo.connectionId,
        repo.executionHostId,
        true
      )
    ]?.data
  const review = github ?? hosted
  if (!review || isStaleMergedGitHubReviewForHead({ data: review }, status.head)) {
    return undefined
  }
  if ((github || hosted?.provider === 'github') && isGitHubPRSuppressed(worktree, review.number)) {
    return undefined
  }
  return review.baseRefName
}

/** Opens a fresh snapshot without mounting or revealing the Source Control sidebar. */
export async function openWorkspaceChanges(
  worktreeId: string,
  targetGroupId?: string
): Promise<void> {
  const state = useAppStore.getState()
  const scope = gitGraphScope(worktreeId, state)
  const hostId = scope?.route.executionHostId
  if (!scope || !hostId) {
    return
  }
  const repo = findIndexedRepoOwnerForHost(state.repos, scope.worktree.repoId, hostId)
  if (!repo || repo.kind === 'folder') {
    return
  }
  const resolvedTargetGroupId = resolveEditorOpenTargetGroupId(state, worktreeId, targetGroupId)
  const ownerKey = JSON.stringify([worktreeId, scope.route])
  const key = JSON.stringify([ownerKey, resolvedTargetGroupId])
  const pendingRequest = pendingOpens.get(key)
  if (pendingRequest && pendingRequest === latestOpens.get(ownerKey)) {
    return
  }
  const request = Symbol()
  pendingOpens.set(key, request)
  latestOpens.set(ownerKey, request)
  const isCurrentRequest = () => latestOpens.get(ownerKey) === request
  let pending: string | number | undefined
  const loadingTimer = setTimeout(() => {
    if (isCurrentRequest()) {
      pending = toast.loading(translate('sourceControl.openingAllChanges', 'Loading changes…'))
    }
  }, 200)
  const ownerChanged = () =>
    new Error(
      translate(
        'sourceControl.changesOwnerChanged',
        'The workspace changed while loading changes. Try again.'
      )
    )
  const guard = captureWorktreeOperationGenerationGuard(
    useAppStore.getState,
    worktreeId,
    scope.route,
    ownerChanged
  )
  const context = {
    target: scope.target,
    worktreeId,
    worktreePath: scope.worktree.path,
    connectionId: scope.connectionId ?? undefined
  }
  const readStatus = () =>
    getRuntimeGitStatus(context, { admissionTier: 'interactive', wakeWslDistro: true })
  try {
    const status = await readStatus()
    if (status.readError) {
      throw new Error(status.readError)
    }
    guard.assertCurrent()
    // A default-base read does not wake WSL; read it after the interactive status did.
    const defaultBase = await getRuntimeRepoBaseRefDefault(hostId, repo.id)
    guard.assertCurrent()
    const baseRef = resolveSourceControlCompareBaseRef({
      enabled: useAppStore.getState().settings?.sourceControlCompareAgainstUpstream ?? false,
      worktreeBaseRef: scope.worktree.baseRef,
      repoBaseRef: repo.worktreeBaseRef,
      upstreamName: status.upstreamStatus?.upstreamName,
      fallbackBaseRef: resolveSourceControlBaseRef({
        worktreeBaseRef: scope.worktree.baseRef,
        reviewBaseRefName: reviewBaseRef(repo, scope.worktree, status),
        repoBaseRef: repo.worktreeBaseRef,
        defaultBaseRef: defaultBase.defaultBaseRef
      })
    })
    const comparison = baseRef ? await getRuntimeGitBranchCompare(context, baseRef) : null
    // A commit between these reads must not combine two different HEAD snapshots.
    if (status.head && comparison?.summary.headOid && status.head !== comparison.summary.headOid) {
      throw ownerChanged()
    }
    guard.assertCurrent()
    const latest = useAppStore.getState()
    const current = latest.getKnownWorktreeById(worktreeId, hostId)
    if (
      !current ||
      current.path !== scope.worktree.path ||
      current.instanceId !== scope.worktree.instanceId
    ) {
      throw ownerChanged()
    }
    if (comparison?.summary.status === 'error') {
      throw new Error(comparison.summary.errorMessage)
    }
    // A navigation during the reads should not pull focus back to the old workspace.
    const activeScope = gitGraphScope(worktreeId, latest)
    if (
      latest.activeWorktreeId !== worktreeId ||
      activeScope?.route.executionHostId !== hostId ||
      activeScope.route.runtimeEnvironmentId !== scope.route.runtimeEnvironmentId
    ) {
      return
    }
    if (!isCurrentRequest()) {
      return
    }
    latest.setGitStatus(worktreeId, status)
    if (comparison) {
      const requestKey = `open-changes:${createBrowserUuid()}`
      latest.beginGitBranchCompareRequest(worktreeId, requestKey, comparison.summary.baseRef)
      latest.setGitBranchCompareResult(worktreeId, requestKey, comparison)
    } else {
      latest.clearGitBranchCompare(worktreeId)
    }
    latest.openAllDiffs(worktreeId, scope.worktree.path, undefined, undefined, status.entries, {
      wholeScope: true,
      targetGroupId: resolvedTargetGroupId,
      executionHostId: hostId,
      runtimeEnvironmentId: scope.route.runtimeEnvironmentId
    })
  } catch (error) {
    if (!isCurrentRequest()) {
      return
    }
    toast.error(translate('sourceControl.openAllChangesFailed', 'Could not load changes'), {
      description: error instanceof Error ? error.message : String(error)
    })
  } finally {
    clearTimeout(loadingTimer)
    if (pending !== undefined) {
      toast.dismiss(pending)
    }
    if (pendingOpens.get(key) === request) {
      pendingOpens.delete(key)
    }
    if (isCurrentRequest()) {
      latestOpens.delete(ownerKey)
    }
  }
}
