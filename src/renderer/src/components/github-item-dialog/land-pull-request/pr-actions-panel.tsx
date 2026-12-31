import React, { useContext } from 'react'
import { CircleDot, GitPullRequest, GitPullRequestClosed, LoaderCircle } from 'lucide-react'
import { useShallow } from '@/store/shallow'
import { useIsolatedStatusAnnouncement } from '@/hooks/use-status-announcement'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/class-names'
import { useAppStore } from '@/store/index'
import { appStoreActions } from '@/store/actions'
import { getGitHubRepoRoutingTarget } from '@/lib/work-items/github/github-source-runtime-context'
import { presentGitHubPRMergeState } from '@/components/github/github-pr-merge-state'
import { resolvePullRequestRepo } from '@/components/github/github-work-item-identity'
import { resolveGitHubPRMergeMethods } from '../../../../../shared/github/pull-requests/merge/pull-request-merge-methods'
import { parseGitHubIssueOrPRLink } from '../../../../../shared/github/repositories/links'
import type { GitHubWorkItem } from '../../../../../shared/github/work-items/work-item-types'
import type { TaskSourceContext } from '../../../../../shared/work-items/task-source-context'
import { useTranslate } from '@/i18n/use-translate'
import { assertTaskPageGitHubDialogStateAuthority } from '@/components/task-page/github/mutations/task-page-github-dialog-state-authority'
import { FailedDetailsRereadContext } from '../load-item-details/failed-details-reread'
import type { GitHubItemDialogProjectOrigin } from '../load-item-details/github-item-dialog-types'
import { PRActionsMergeMenu } from './pr-actions-merge-menu'
import { WorkItemStateBadge } from '../load-item-details/work-item-state-badge'
import { usePullRequestMerge } from './use-pull-request-merge'
import { usePullRequestStateChange } from './use-pull-request-state-change'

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
  const reread = useContext(FailedDetailsRereadContext)
  const actionItem = { ...item, state: localState }
  const mergePresentation = presentGitHubPRMergeState(actionItem, t)
  const mergeMethods = resolveGitHubPRMergeMethods(actionItem.mergeMethodSettings)
  const mergeTarget = useAppStore(
    useShallow((s) => getGitHubRepoRoutingTarget(s, item.repoId ?? repoId ?? null, sourceContext))
  )
  const canMergeWithRepoContext = !!repoPath || mergeTarget.kind === 'environment'
  const canMutateState = localState !== 'merged' && (canMergeWithRepoContext || !!projectOrigin)
  const ownerRepo = parseGitHubIssueOrPRLink(item.url)?.slug

  // Search results lag GitHub: until they catch up, a Tasks refetch must not bring the old state back.
  const holdState = (state: GitHubWorkItem['state']): { revert: () => boolean } =>
    assertTaskPageGitHubDialogStateAuthority({
      repoId: item.repoId,
      itemId: item.id,
      state,
      sourceContext,
      ownerRepo
    })
  const showState = (state: GitHubWorkItem['state'], refused?: boolean): void => {
    onStateChange(state)
    reread.keepState(state, refused)
    appStoreActions.patchWorkItem(item.id, { state }, item.repoId, { sourceContext, ownerRepo })
    if (projectOrigin) {
      appStoreActions.patchProjectRowContent(projectOrigin.cacheKey, projectOrigin.projectItemId, {
        state
      })
    }
  }

  const { nextState, statePending, changeState } = usePullRequestStateChange({
    item,
    localState,
    repoPath,
    repoId,
    sourceContext,
    projectOrigin,
    holdState,
    showState,
    announce,
    onMutated
  })
  const { mergePending, merge, setAutoMerge } = usePullRequestMerge({
    address: {
      target: mergeTarget,
      item,
      repoPath,
      repoId,
      sourceContext,
      prRepo: resolvePullRequestRepo(item, projectOrigin)
    },
    expectedHeadSha: headSha ?? item.headSha ?? null,
    holdState,
    showState,
    announce,
    onMutated,
    rereadFailed: reread.failedNow
  })
  const mergeDisabled =
    !canMergeWithRepoContext ||
    reread.failed ||
    mergePending ||
    !mergePresentation.directMergeAvailable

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
          mergeUnverified={reread.failed}
          canMergeWithRepoContext={canMergeWithRepoContext}
          mergePresentation={mergePresentation}
          mergeMethods={mergeMethods}
          onMerge={(method) => {
            if (!mergeDisabled) {
              void merge(method)
            }
          }}
          onAutoMerge={() => {
            if (canMergeWithRepoContext && mergePresentation.autoMergeAction) {
              const enabled = mergePresentation.autoMergeAction.kind === 'enable'
              void setAutoMerge(enabled, mergeMethods.defaultMethod)
            }
          }}
        />

        <Button
          type="button"
          variant={nextState === 'closed' ? 'outline' : 'secondary'}
          size="sm"
          className={cn(
            'w-full justify-center gap-2',
            'h-auto min-h-8 whitespace-normal',
            nextState === 'closed' &&
              'border-border bg-background text-foreground hover:bg-accent hover:text-accent-foreground dark:border-input dark:bg-input/30 dark:hover:bg-input/50'
          )}
          disabled={!canMutateState || statePending}
          onClick={() => void changeState()}
        >
          {statePending ? (
            <LoaderCircle className="size-3.5 animate-spin" />
          ) : nextState === 'closed' ? (
            <GitPullRequestClosed className="size-3.5 text-destructive" />
          ) : (
            <CircleDot className="size-3.5" />
          )}
          <span className="py-1">
            {nextState === 'closed'
              ? t('auto.components.GitHubItemDialog.21860b58d0', 'Close pull request')
              : t('auto.components.GitHubItemDialog.ec5c4b3ab2', 'Reopen PR')}
          </span>
        </Button>
      </div>
    </aside>
  )
}
