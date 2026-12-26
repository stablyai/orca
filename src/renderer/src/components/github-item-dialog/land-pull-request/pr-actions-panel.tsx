import React, { useCallback, useState } from 'react'
import { useShallow } from '@/store/shallow'
import { CircleDot, GitPullRequest, GitPullRequestClosed, LoaderCircle } from 'lucide-react'
import { toast } from 'sonner'
import { useIsolatedStatusAnnouncement } from '@/hooks/use-status-announcement'
import { Button } from '@/components/ui/button'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import { cn } from '@/lib/class-names'
import { useAppStore } from '@/store/index'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import {
  getGitHubRepoRoutingTarget,
  getGitHubRuntimeRepoId
} from '@/lib/work-items/github/github-source-runtime-context'
import { presentGitHubPRMergeState } from '@/components/github/github-pr-merge-state'
import { resolveGitHubPRMergeMethods } from '../../../../../shared/github/pull-requests/merge/pull-request-merge-methods'
import { parseGitHubIssueOrPRLink } from '../../../../../shared/github/repositories/links'
import type { GitHubPRMergeMethod } from '../../../../../shared/github/pull-requests/pull-request-types'
import type { GitHubWorkItem } from '../../../../../shared/github/work-items/work-item-types'
import type { TaskSourceContext } from '../../../../../shared/work-items/task-source-context'
import { useTranslate } from '@/i18n/use-translate'
import {
  getPullRequestMergeConfirmationTitle,
  getPullRequestMergeMethodLabel,
  getPullRequestQueuedMessage,
  getPullRequestStateConfirmationTitle
} from '@/components/github/pull-request-confirmation-copy'
import { assertTaskPageGitHubDialogStateAuthority } from '@/components/task-page/github/mutations/task-page-github-dialog-state-authority'
import { resolvePullRequestRepo } from '@/components/github/github-work-item-identity'
import { notifyWorkItemDetailsMutation } from '@/components/github/github-work-item-comment-mutations'
import { runPullRequestStateUpdate } from '@/components/github/github-work-item-edit-mutations'
import type { GitHubItemDialogProjectOrigin } from '../load-item-details/github-item-dialog-types'
import { PRActionsMergeMenu } from './pr-actions-merge-menu'
import { WorkItemStateBadge } from '../load-item-details/work-item-state-badge'
import { codeHostErrorText } from '@/lib/source-control/remote/code-host-error-copy'
import { appStoreActions } from '@/store/actions'

export function PRActionsPanel({
  item,
  headSha,
  repoPath,
  repoId,
  sourceContext,
  projectOrigin,
  localState,
  onStateChange,
  onMutated
}: {
  item: GitHubWorkItem
  /** Head from the loaded details; falls back to the list item's head. */
  headSha: string | undefined
  repoPath: string | null
  repoId: string | null
  sourceContext?: TaskSourceContext | null
  projectOrigin: GitHubItemDialogProjectOrigin | undefined
  localState: GitHubWorkItem['state']
  onStateChange: (state: GitHubWorkItem['state']) => void
  onMutated: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const { announce, statusRegion } = useIsolatedStatusAnnouncement()
  const [statePending, setStatePending] = useState(false)
  const [mergePending, setMergePending] = useState(false)
  const patchWorkItem = appStoreActions.patchWorkItem
  const patchProjectRowContent = appStoreActions.patchProjectRowContent
  const confirm = useConfirmationDialog()
  const actionItem = { ...item, state: localState }
  const mergePresentation = presentGitHubPRMergeState(actionItem, t)
  const mergeMethods = resolveGitHubPRMergeMethods(actionItem.mergeMethodSettings)
  const mergeTarget = useAppStore(
    useShallow((s) => getGitHubRepoRoutingTarget(s, item.repoId ?? repoId ?? null, sourceContext))
  )
  const prRepo = resolvePullRequestRepo(item, projectOrigin)
  const canMutateWithRepoContext =
    !!repoPath || !!projectOrigin || mergeTarget.kind === 'environment'
  const canMutateState = localState !== 'merged' && canMutateWithRepoContext
  const nextState: 'open' | 'closed' = localState === 'closed' ? 'open' : 'closed'
  const canMergeWithRepoContext = !!repoPath || mergeTarget.kind === 'environment'
  const mergeDisabled =
    !canMergeWithRepoContext || mergePending || !mergePresentation.directMergeAvailable

  const patchProjectRowIfNeeded = useCallback(
    (state: GitHubWorkItem['state']) => {
      if (!projectOrigin) {
        return
      }
      patchProjectRowContent(projectOrigin.cacheKey, projectOrigin.projectItemId, { state })
    },
    [patchProjectRowContent, projectOrigin]
  )

  const applyStatePatch = useCallback(
    (state: GitHubWorkItem['state']) => {
      onStateChange(state)
      patchWorkItem(item.id, { state }, item.repoId, {
        repoHostId: item.repoHostId,
        sourceContext,
        ownerRepo: parseGitHubIssueOrPRLink(item.url)?.slug
      })
      patchProjectRowIfNeeded(state)
    },
    [
      item.id,
      item.repoId,
      item.repoHostId,
      item.url,
      onStateChange,
      patchProjectRowIfNeeded,
      patchWorkItem,
      sourceContext
    ]
  )

  const handleStateChange = async (): Promise<void> => {
    if (!canMutateState || statePending) {
      return
    }
    const label =
      nextState === 'closed'
        ? t('auto.components.GitHubItemDialog.4aecf121e7', 'Close')
        : t('auto.components.GitHubItemDialog.8812225174', 'Reopen')
    const confirmed = await confirm({
      title: getPullRequestStateConfirmationTitle(nextState, item.number),
      description:
        nextState === 'closed'
          ? t(
              'auto.components.GitHubItemDialog.de45fedf7b',
              'This will close the pull request on GitHub.'
            )
          : t(
              'auto.components.GitHubItemDialog.b6f1b7adbd',
              'This will reopen the pull request on GitHub.'
            ),
      confirmLabel: label,
      confirmVariant: nextState === 'closed' ? 'destructive' : 'default'
    })
    if (!confirmed) {
      return
    }
    const previousState = localState
    setStatePending(true)
    // Keep registry authority so search-lagged Tasks refetches cannot revert this mutation.
    const authority = assertTaskPageGitHubDialogStateAuthority({
      repoId: item.repoId,
      repoHostId: item.repoHostId,
      itemId: item.id,
      state: nextState,
      sourceContext,
      ownerRepo: parseGitHubIssueOrPRLink(item.url)?.slug
    })
    applyStatePatch(nextState)
    try {
      await runPullRequestStateUpdate({
        repoPath,
        repoId,
        sourceContext,
        projectOrigin,
        number: item.number,
        prRepo,
        updates: { state: nextState }
      })
      useAppStore.getState().recordFeatureInteraction('github-tasks')
      announce(
        nextState === 'closed'
          ? t('auto.components.GitHubItemDialog.9f88657c4e', 'Pull request closed')
          : t('auto.components.GitHubItemDialog.bd3b4492a0', 'Pull request reopened')
      )
    } catch (err) {
      if (authority.revert()) {
        applyStatePatch(previousState)
      }
      // Why: full sentences per branch — interpolating a lowercased label breaks locales with different casing rules.
      toast.error(
        readIpcErrorDetail(err) ??
          (nextState === 'closed'
            ? t('auto.components.GitHubItemDialog.09d67a0f9b', 'Failed to close pull request')
            : t('auto.components.GitHubItemDialog.88809e79db', 'Failed to reopen pull request'))
      )
    } finally {
      setStatePending(false)
      // Why: a failed response doesn't prove the host kept the old state; reread after the revert so the dialog shows what landed.
      onMutated()
    }
  }

  const handleMerge = async (method: GitHubPRMergeMethod): Promise<void> => {
    if (mergeDisabled) {
      return
    }
    const expectedHeadSha = headSha ?? item.headSha ?? null
    const label = getPullRequestMergeMethodLabel(method)
    const confirmed = await confirm({
      title: getPullRequestMergeConfirmationTitle(method, item.number),
      description: t(
        'auto.components.GitHubItemDialog.a27ee5ca1a',
        'This will update the pull request on GitHub.'
      ),
      confirmLabel: label
    })
    if (!confirmed) {
      return
    }
    setMergePending(true)
    try {
      const result =
        mergeTarget.kind === 'environment'
          ? await callRuntimeRpc(
              mergeTarget,
              'github.mergePR',
              {
                repo: getGitHubRuntimeRepoId(sourceContext, repoId ?? item.repoId),
                prNumber: item.number,
                method,
                prRepo,
                expectedHeadSha
              },
              { timeoutMs: 30_000 }
            )
          : await window.api.gh.mergePR({
              repoPath: repoPath ?? '',
              repoId: repoId ?? undefined,
              sourceContext,
              prNumber: item.number,
              method,
              prRepo,
              expectedHeadSha
            })
      if (!result.ok) {
        toast.error(
          codeHostErrorText(result) ||
            t('auto.components.GitHubItemDialog.aba792c8b3', 'Failed to merge pull request')
        )
        return
      }
      if (!result.queued) {
        // Why: merge is confirmed here; hold 'merged' against search-lagged refetches.
        assertTaskPageGitHubDialogStateAuthority({
          repoId: item.repoId,
          repoHostId: item.repoHostId,
          itemId: item.id,
          state: 'merged',
          sourceContext,
          ownerRepo: parseGitHubIssueOrPRLink(item.url)?.slug
        })
        applyStatePatch('merged')
      }
      if (mergeTarget.kind === 'environment') {
        notifyWorkItemDetailsMutation(
          {
            repoPath: repoPath ?? '',
            repoId: item.repoId,
            sourceContext,
            type: 'pr',
            number: item.number
          },
          { local: false }
        )
      }
      useAppStore.getState().recordFeatureInteraction('github-tasks')
      if (result.queued) {
        toast.success(getPullRequestQueuedMessage())
      } else {
        announce(t('auto.components.GitHubItemDialog.dbe5e2448e', 'Pull request merged'))
      }
    } catch (err) {
      toast.error(
        readIpcErrorDetail(err) ??
          t('auto.components.GitHubItemDialog.aba792c8b3', 'Failed to merge pull request')
      )
    } finally {
      setMergePending(false)
      // Why: a failed response doesn't prove the host kept the old state; reread on every attempted write.
      onMutated()
    }
  }

  const handleAutoMerge = async (): Promise<void> => {
    if (!canMergeWithRepoContext || !mergePresentation.autoMergeAction) {
      return
    }
    const enabled = mergePresentation.autoMergeAction.kind === 'enable'
    setMergePending(true)
    try {
      const result =
        mergeTarget.kind === 'environment'
          ? await callRuntimeRpc(
              mergeTarget,
              'github.setPRAutoMerge',
              {
                repo: getGitHubRuntimeRepoId(sourceContext, repoId ?? item.repoId),
                prNumber: item.number,
                enabled,
                method: enabled ? mergeMethods.defaultMethod : undefined,
                prRepo
              },
              { timeoutMs: 30_000 }
            )
          : await window.api.gh.setPRAutoMerge({
              repoPath: repoPath ?? '',
              repoId: repoId ?? undefined,
              sourceContext,
              prNumber: item.number,
              enabled,
              method: enabled ? mergeMethods.defaultMethod : undefined,
              prRepo
            })
      if (!result.ok) {
        toast.error(
          codeHostErrorText(result) ||
            (enabled
              ? t('auto.components.GitHubItemDialog.825a8fb8cd', 'Failed to enable auto-merge')
              : t('auto.components.GitHubItemDialog.ce360fc318', 'Failed to disable auto-merge'))
        )
        return
      }
      if (mergeTarget.kind === 'environment') {
        notifyWorkItemDetailsMutation(
          {
            repoPath: repoPath ?? '',
            repoId: item.repoId,
            sourceContext,
            type: 'pr',
            number: item.number
          },
          { local: false }
        )
      }
      useAppStore.getState().recordFeatureInteraction('github-tasks')
      toast.success(
        enabled
          ? t('auto.components.GitHubItemDialog.a35ea5a0f6', 'Auto-merge enabled')
          : t('auto.components.GitHubItemDialog.4b390bd50d', 'Auto-merge disabled')
      )
    } catch (err) {
      toast.error(
        readIpcErrorDetail(err) ??
          (enabled
            ? t('auto.components.GitHubItemDialog.825a8fb8cd', 'Failed to enable auto-merge')
            : t('auto.components.GitHubItemDialog.ce360fc318', 'Failed to disable auto-merge'))
      )
    } finally {
      setMergePending(false)
      onMutated()
    }
  }

  return (
    <aside className="rounded-lg border border-border/50 bg-card/50 p-3 shadow-xs">
      {statusRegion}
      <div className="mb-3 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <GitPullRequest className="size-3.5 text-muted-foreground" />
          <span className="text-[13px] font-medium text-foreground">
            {t('auto.components.GitHubItemDialog.a2495e4784', 'Pull request')}
          </span>
        </div>
        <WorkItemStateBadge item={actionItem} />
      </div>

      <div className="grid gap-2">
        <PRActionsMergeMenu
          itemUrl={item.url}
          mergePending={mergePending}
          mergeDisabled={mergeDisabled}
          canMergeWithRepoContext={canMergeWithRepoContext}
          mergePresentation={mergePresentation}
          mergeMethods={mergeMethods}
          onMerge={(method) => void handleMerge(method)}
          onAutoMerge={() => void handleAutoMerge()}
        />

        <Button
          type="button"
          variant={nextState === 'closed' ? 'outline' : 'secondary'}
          size="sm"
          className={cn(
            'w-full justify-center gap-2',
            nextState === 'closed' &&
              'border-border bg-background text-foreground hover:bg-accent hover:text-accent-foreground dark:border-input dark:bg-input/30 dark:hover:bg-input/50'
          )}
          disabled={!canMutateState || statePending}
          onClick={() => void handleStateChange()}
        >
          {statePending ? (
            <LoaderCircle className="size-3.5 animate-spin" />
          ) : nextState === 'closed' ? (
            <GitPullRequestClosed className="size-3.5 text-destructive" />
          ) : (
            <CircleDot className="size-3.5" />
          )}
          {nextState === 'closed'
            ? t('auto.components.GitHubItemDialog.21860b58d0', 'Close pull request')
            : t('auto.components.GitHubItemDialog.ec5c4b3ab2', 'Reopen PR')}
        </Button>
      </div>
    </aside>
  )
}
