import { getTaskSourceCacheScope } from '#shared/work-items/task-source-context'
import React, { useCallback, useEffect, useMemo, useState } from 'react'
import {
  CircleDot,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft
} from 'lucide-react'
import { toast } from 'sonner'
import { useAppStore } from '@/store/index'
import { useAllWorktrees } from '@/store/slices/worktrees/listing/use-worktree-catalog'
import { findGithubPrWorkspaceAttachment } from '@/lib/work-items/github/github-work-item-workspace-attachment'
import { activateAndRevealWorktreeWithOutcome } from '@/lib/workspace/activation/worktree-activation'
import { workspaceNavigationRequested } from '@/lib/workspace/activation/worktree-activation-outcome'
import { getWorktreeAttachmentLabel } from '@/lib/workspace/display/worktree-attachment-label'
import { copyClipboardText } from '@/lib/clipboard/copy-clipboard-text'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import type { GitHubWorkItem } from '#shared/github/work-items/work-item-types'
import type { PullRequestPageProps } from '../page-types'
import { GitHubWorkItemTargetContext } from '@/lib/work-items/github/github-work-item-target-context'
import { useGitHubWorkItemDetails } from '@/components/github-item-dialog/load-item-details/use-github-work-item-details'
import {
  FailedDetailsRereadNotice,
  useFailedDetailsReread
} from '@/components/github-item-dialog/load-item-details/failed-details-reread'
import { WorkItemDetailsErrorPane } from '@/components/github-item-dialog/load-item-details/work-item-details-error-pane'
import { GHEditSection } from '../edit/section'
import { useIsolatedStatusAnnouncement } from '@/hooks/use-status-announcement'
import { usePullRequestStateActions } from '../actions/pull-request-state-actions'
import { PRStatusStrip } from '../actions/status-strip'
import { PullRequestPageHeader } from './header'
import { PullRequestPageTabs } from './tabs-shell'

export default function PullRequestPage(props: PullRequestPageProps): React.JSX.Element {
  const { workItem, sourceContext } = props
  const key = [
    props.repoId ?? workItem?.repoId,
    props.repoPath,
    workItem?.url,
    workItem?.type,
    workItem?.number,
    sourceContext ? getTaskSourceCacheScope(sourceContext) : ''
  ].join('\0')
  if (!workItem) {
    return <div className="h-full bg-background" />
  }
  return <PullRequestPageItem key={key} {...props} workItem={workItem} />
}

function PullRequestPageItem({
  workItem,
  repoPath,
  repoId,
  sourceContext,
  initialTab,
  backLabel: backLabelOverride,
  projectOrigin,
  onUse,
  onReviewRequestsChange,
  onClose
}: PullRequestPageProps & { workItem: GitHubWorkItem }): React.JSX.Element {
  const t = useTranslate()
  const backLabel =
    backLabelOverride ?? t('auto.components.TaskPage.backToPullRequests', 'Pull requests')
  const workItemId = workItem?.id
  const [localState, setLocalState] = useState<GitHubWorkItem['state']>(workItem?.state ?? 'open')
  const [localLabels, setLocalLabels] = useState<string[]>(workItem?.labels ?? [])
  const workItemState = workItem?.state
  const workItemLabels = workItem?.labels
  const effectiveRepoId = repoId ?? workItem?.repoId ?? null
  const allWorktrees = useAllWorktrees()
  const attachedWorkspace = useMemo(
    () =>
      workItem?.type === 'pr'
        ? findGithubPrWorkspaceAttachment(
            allWorktrees,
            effectiveRepoId,
            workItem.number,
            workItem.url
          )
        : null,
    [allWorktrees, effectiveRepoId, workItem]
  )
  const attachedWorkspaceLabel = attachedWorkspace
    ? getWorktreeAttachmentLabel(attachedWorkspace)
    : null

  const {
    targetContext,
    tab,
    setTab,
    details,
    error,
    detailsLoaded,
    detailsPending,
    detailsCacheKey,
    appendOptimisticComment,
    canUseDetailsRepoContext,
    displayWorkItem,
    pendingViewedPaths,
    invalidateCurrentDetailsCache,
    retryStartingWsl,
    handlePRFileViewedChange
  } = useGitHubWorkItemDetails({
    workItem,
    repoPath,
    effectiveRepoId,
    sourceContext,
    initialTab,
    projectOrigin,
    onReviewRequestsChange
  })

  const detailsState = details?.item.state
  // Sync lifted edit state during render so each refresh commits once instead of twice.
  const [syncedFrom, setSyncedFrom] = useState<{
    workItemId: typeof workItemId
    workItemState: typeof workItemState
    workItemLabels: typeof workItemLabels
    detailsState: typeof detailsState
  } | null>(null)
  const itemChanged = syncedFrom === null || syncedFrom.workItemId !== workItemId
  const workItemChanged =
    syncedFrom === null ||
    itemChanged ||
    syncedFrom.workItemState !== workItemState ||
    syncedFrom.workItemLabels !== workItemLabels
  const detailsChanged =
    syncedFrom === null || itemChanged || syncedFrom.detailsState !== detailsState
  if (workItemChanged || detailsChanged) {
    setSyncedFrom({ workItemId, workItemState, workItemLabels, detailsState })
    // Why: reset on item switch or when the same item gets an optimistic cache patch from the table.
    if (workItemChanged && workItemState && workItemLabels) {
      setLocalState(workItemState)
      setLocalLabels(workItemLabels)
    }
    // Why: post-write rereads land in details, not the workItem prop; follow a changed details state so actions and header show what the host has (even after a failed write).
    if (detailsChanged && detailsState) {
      setLocalState(detailsState)
    }
    // GitHub cannot undo a merge, so Merged from either source is the newer fact.
    if (workItemState === 'merged' || detailsState === 'merged') {
      setLocalState('merged')
    }
  }

  const reread = useFailedDetailsReread(detailsCacheKey)

  // Why: the opened row can predate the details, or a list refresh can be newer; the row keeps the id.
  const currentItem = useMemo(
    () =>
      displayWorkItem && !(Date.parse(workItem.updatedAt) > Date.parse(displayWorkItem.updatedAt))
        ? { ...displayWorkItem, id: workItem.id }
        : workItem,
    [displayWorkItem, workItem]
  )

  const handleUseWorkItem = useCallback((): void => {
    const targetRepoId = effectiveRepoId
    onUse(
      targetRepoId && targetRepoId !== currentItem.repoId
        ? { ...currentItem, repoId: targetRepoId }
        : currentItem
    )
  }, [effectiveRepoId, onUse, currentItem])

  const handleOpenOrUsePR = useCallback((): void => {
    if (!workItem) {
      return
    }
    const targetRepoId = effectiveRepoId
    const currentAttached = findGithubPrWorkspaceAttachment(
      useAppStore.getState().allWorktrees(),
      targetRepoId,
      workItem.number,
      workItem.url
    )
    if (!currentAttached) {
      handleUseWorkItem()
      return
    }

    const result = activateAndRevealWorktreeWithOutcome(currentAttached.id, {
      navigationIntent: 'user-open'
    })
    if (!workspaceNavigationRequested(result)) {
      toast.error(
        translate(
          'auto.components.PullRequestPage.61bfc81ada',
          'Unable to open the workspace attached to this pull request.'
        )
      )
    }
  }, [effectiveRepoId, handleUseWorkItem, workItem])

  // Why: Radix can leave `pointer-events: none` on <body> when opening right after another overlay closes, killing header clicks; poll a few frames to clear it.
  useEffect(() => {
    if (!workItem) {
      return
    }
    let cancelled = false
    let count = 0
    let frameId: number | null = null
    const tick = (): void => {
      frameId = null
      if (cancelled) {
        return
      }
      if (document.body.style.pointerEvents === 'none') {
        document.body.style.pointerEvents = ''
      }
      if (count++ < 5) {
        frameId = requestAnimationFrame(tick)
      }
    }
    tick()
    return () => {
      cancelled = true
      if (frameId !== null) {
        cancelAnimationFrame(frameId)
      }
    }
  }, [workItem])

  const Icon =
    workItem?.type === 'pr'
      ? localState === 'merged'
        ? GitMerge
        : localState === 'closed'
          ? GitPullRequestClosed
          : localState === 'draft'
            ? GitPullRequestDraft
            : GitPullRequest
      : CircleDot
  const body = details?.body ?? ''
  const comments = details?.comments ?? []
  const files = details?.files ?? []
  const filesUnavailable = details?.filesUnavailable ?? false
  const checks = details?.checks ?? []
  const handleCopyWorkItemLink = useCallback(async (): Promise<void> => {
    if (!workItem) {
      return
    }
    await copyClipboardText({
      text: workItem.url,
      failureMessage: translate(
        'auto.components.PullRequestPage.e0b15c793f',
        'Failed to copy GitHub link'
      ),
      successMessage: translate('auto.components.PullRequestPage.992e799227', 'GitHub link copied')
    })
  }, [workItem])

  const statusItem = displayWorkItem ?? workItem
  const { announce, statusRegion } = useIsolatedStatusAnnouncement()
  const stateActions = usePullRequestStateActions({
    item: statusItem,
    headSha: details?.headSha,
    reread,
    verdictReady: detailsLoaded && !!details?.headSha && !filesUnavailable,
    repoPath,
    repoId: effectiveRepoId,
    sourceContext,
    projectOrigin,
    localState,
    onStateChange: setLocalState,
    announce,
    onMutated: invalidateCurrentDetailsCache
  })
  // Why: Fix checks opens the Checks tab's own dialog, so the bar leaves a request for that tab to take on mount.
  const [fixChecksRequested, setFixChecksRequested] = useState(false)
  const [fixingChecks, setFixingChecks] = useState(false)
  const showStatusStrip = workItem.type === 'pr' && !error

  const content = (
    <div className="flex h-full min-h-0 flex-col">
      {statusRegion}
      <PullRequestPageHeader
        workItem={currentItem}
        displayWorkItem={displayWorkItem}
        backLabel={backLabel}
        onClose={onClose}
        onCopyLink={() => {
          void handleCopyWorkItemLink()
        }}
        hasAttachedWorkspace={attachedWorkspace !== null}
        attachedWorkspaceLabel={attachedWorkspaceLabel}
        localState={localState}
        Icon={Icon}
        stateActions={stateActions}
        viewerReview={details?.viewerReview}
        onOpenOrUsePR={handleOpenOrUsePR}
        onUseWorkItem={handleUseWorkItem}
      />

      {(canUseDetailsRepoContext || projectOrigin) && (
        <GHEditSection
          item={displayWorkItem ?? workItem}
          repoPath={repoPath}
          repoId={effectiveRepoId}
          sourceContext={sourceContext}
          projectOrigin={projectOrigin}
          localState={localState}
          localLabels={localLabels}
          onStateChange={setLocalState}
          onLabelsChange={setLocalLabels}
          onMutated={invalidateCurrentDetailsCache}
          assignees={details?.assignees ?? []}
          onUse={onUse}
        />
      )}

      {showStatusStrip ? (
        <FailedDetailsRereadNotice
          reread={reread}
          className="px-6 py-1.5"
          onRetry={retryStartingWsl}
        />
      ) : null}

      <div className="min-h-0 flex-1">
        {error ? (
          <WorkItemDetailsErrorPane error={error} onRetryStartingWsl={retryStartingWsl} />
        ) : (
          <PullRequestPageTabs
            tab={tab}
            onTabChange={(nextTab) => {
              // Why: a Fix checks request belongs to that one trip to Checks; leaving drops it.
              if (nextTab !== 'checks') {
                setFixChecksRequested(false)
              }
              setTab(nextTab)
            }}
            workItem={displayWorkItem ?? workItem}
            displayWorkItem={displayWorkItem}
            repoPath={repoPath}
            effectiveRepoId={effectiveRepoId}
            sourceContext={sourceContext}
            projectOrigin={projectOrigin}
            body={body}
            bodyImageUrls={details?.bodyImageUrls}
            comments={comments}
            files={files}
            filesUnavailable={filesUnavailable}
            checks={checks}
            // Why: includes the first commit before the read is marked pending, so tabs never paint empty copy early.
            loading={detailsPending}
            detailsLoaded={detailsLoaded}
            details={details}
            detailsCacheKey={detailsCacheKey}
            pendingViewedPaths={pendingViewedPaths}
            invalidateCurrentDetailsCache={invalidateCurrentDetailsCache}
            appendOptimisticComment={appendOptimisticComment}
            handlePRFileViewedChange={handlePRFileViewedChange}
            onReviewRequestsChange={onReviewRequestsChange}
            statusStrip={
              showStatusStrip ? (
                <PRStatusStrip
                  item={statusItem}
                  localState={localState}
                  checks={checks}
                  actions={stateActions}
                  viewerReview={details?.viewerReview}
                  approveReady={stateActions.verdictReady}
                  canFixChecks={Boolean(effectiveRepoId)}
                  fixChecksPending={fixChecksRequested || fixingChecks}
                  onFixChecks={() => {
                    setFixChecksRequested(true)
                    setTab('checks')
                  }}
                />
              ) : null
            }
            fixChecksRequested={fixChecksRequested}
            onFixChecksRequestHandled={() => setFixChecksRequested(false)}
            onFixingChecksChange={setFixingChecks}
          />
        )}
      </div>
    </div>
  )

  return (
    <GitHubWorkItemTargetContext.Provider value={targetContext}>
      <div className="@container flex h-full min-h-0 flex-col overflow-hidden bg-background">
        {content}
      </div>
    </GitHubWorkItemTargetContext.Provider>
  )
}
