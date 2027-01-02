import React from 'react'
import { ChevronDown, ExternalLink, GitMerge, LoaderCircle, Wrench } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ButtonGroup } from '@/components/ui/button-group'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/class-names'
import { presentGitHubPRMergeState } from '@/components/github/github-pr-merge-state'
import { getCheckCounts } from '@/components/github/pr-check-counts'
import {
  getGitHubPRMergeChip,
  resolveGitHubPRMergeState,
  type HostedReviewMergeTone
} from '#shared/github/pull-requests/merge/pull-request-merge-state'
import { getBrokenChecks } from '#shared/source-control/checks/pr-checks-fix-prompt'
import { summarizeProviderChecks } from '#shared/source-control/checks/provider-check-summary'
import { useTranslate } from '@/i18n/use-translate'
import { getPullRequestMergeMethodLabel } from '@/components/github/pull-request-confirmation-copy'
import type { GitHubWorkItem } from '#shared/github/work-items/work-item-types'
import type { PRCheckDetail } from '#shared/github/checks/check-types'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { getSolidStateTone } from '../presentation/state-badge'
import type { PullRequestStateActions } from './pull-request-state-actions'
import type { GitHubPRViewerReview } from '#shared/github/pull-requests/pr-review-submission'
import { PRApprovePopover } from './approve-popover'

const DOT_TONE: Record<HostedReviewMergeTone, string> = {
  neutral: 'bg-muted-foreground',
  success: 'bg-status-success',
  warning: 'bg-status-warning',
  danger: 'bg-destructive'
}

/** The strip under the tabs: where the PR stands and the one action that moves it forward, on every tab. */
export function PRStatusStrip({
  item,
  localState,
  checks,
  actions,
  viewerReview,
  approveReady,
  canFixChecks,
  fixChecksPending,
  onFixChecks
}: {
  item: GitHubWorkItem
  localState: GitHubWorkItem['state']
  checks: PRCheckDetail[]
  actions: PullRequestStateActions
  viewerReview: GitHubPRViewerReview | undefined
  /** The details are in, so an approval attaches to the head commit on screen. */
  approveReady: boolean
  /** Fix checks launches an agent in a registered repo; without one the action is unavailable. */
  canFixChecks: boolean
  /** A Fix checks request or launch is in flight. */
  fixChecksPending: boolean
  onFixChecks: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const brokenCount = getBrokenChecks(checks).length
  const actionItem = {
    ...item,
    state: localState,
    // Why: fallback check reads have no summary, and cancelled checks would then read as able to merge.
    checksSummary:
      item.checksSummary ?? (brokenCount > 0 ? summarizeProviderChecks(checks) : undefined)
  }
  const { canMutateState, canMergeWithRepoContext, mergeUnverified, mergeMethods } = actions

  // Why: merged, closed and draft reuse the header chip's fill so both read as the same state.
  let dotClass = getSolidStateTone(actionItem)
  let label: string
  let tooltip: string | null = null
  let trailing: React.ReactNode = null
  const fixChecksButton = (variant: 'default' | 'outline'): React.JSX.Element => (
    <Button
      type="button"
      variant={variant}
      size="toolbar"
      disabled={!canFixChecks || fixChecksPending}
      aria-busy={fixChecksPending}
      onClick={onFixChecks}
    >
      {fixChecksPending ? (
        <LoaderCircle className="size-3.5 animate-spin" />
      ) : (
        <Wrench className="size-3.5" />
      )}
      {t('auto.components.PullRequestPage.c808db1dd1', 'Fix checks')}
    </Button>
  )

  if (localState === 'merged') {
    label = item.baseRefName
      ? t('auto.components.PullRequestPage.statusMergedInto', 'Merged into {{base}}', {
          base: item.baseRefName
        })
      : t('auto.components.github.pr.merge.state.83ecdbb4a6', 'Merged')
  } else if (localState === 'closed') {
    label = t('auto.components.github.pr.merge.state.4f976d3450', 'Closed')
    trailing = canMutateState ? (
      <Button
        type="button"
        variant="outline"
        size="toolbar"
        disabled={actions.statePending}
        onClick={() => actions.changeState('open')}
      >
        {actions.statePending ? <LoaderCircle className="size-3.5 animate-spin" /> : null}
        {t('auto.components.PullRequestPage.2f5195c6a0', 'Reopen')}
      </Button>
    ) : null
  } else if (localState === 'draft') {
    label = t('auto.components.github.pr.merge.state.ec8e2cebaa', 'Draft')
    trailing = (
      <>
        {brokenCount > 0 ? fixChecksButton('outline') : null}
        <Button
          type="button"
          size="toolbar"
          disabled={!canMergeWithRepoContext || actions.readyPending}
          onClick={actions.markReady}
        >
          {actions.readyPending ? <LoaderCircle className="size-3.5 animate-spin" /> : null}
          {t('auto.components.PullRequestPage.readyForReview', 'Ready for review')}
        </Button>
      </>
    )
  } else {
    const failingCount = getCheckCounts(checks).failing
    const presentation = presentGitHubPRMergeState(actionItem, t)
    const chip = getGitHubPRMergeChip(resolveGitHubPRMergeState(actionItem).kind, actionItem)
    dotClass = DOT_TONE[failingCount > 0 ? 'danger' : chip.tone]
    label =
      failingCount > 0
        ? t('auto.components.PullRequestPage.statusChecksFailing', '{{count}} checks failing', {
            count: failingCount,
            defaultValue_one: '{{count}} check failing'
          })
        : presentation.label
    tooltip = presentation.tooltip === label ? null : presentation.tooltip
    const writeBlocked = !canMergeWithRepoContext || actions.mergePending
    const mergeDisabled = writeBlocked || mergeUnverified || !presentation.directMergeAvailable
    const autoMerge = presentation.autoMergeAction
    const autoMergeDisabled = writeBlocked || (mergeUnverified && autoMerge?.kind === 'enable')
    const primaryDisabled = autoMerge ? autoMergeDisabled : mergeDisabled
    const primaryLabel =
      autoMerge?.label ?? getPullRequestMergeMethodLabel(mergeMethods.defaultMethod, t)
    // Why: with failing checks, Fix checks is the primary and a green merge would read as safe.
    const mergeVariant = brokenCount > 0 ? 'outline' : 'merge'
    trailing =
      chip.kind === 'conflicts' && failingCount === 0 ? (
        <Button
          type="button"
          variant="outline"
          size="toolbar"
          onClick={(event) => openAppHttpLink(item.url, { event })}
        >
          <ExternalLink className="size-3.5" />
          {t('auto.components.PullRequestPage.8ecda455a0', 'Open on GitHub')}
        </Button>
      ) : (
        <>
          {brokenCount > 0 ? fixChecksButton('default') : null}
          <DropdownMenu modal={false}>
            <ButtonGroup className="min-w-0">
              {/* Why: the label can truncate, so hover or keyboard focus shows the full action name. */}
              <Tooltip>
                <TooltipTrigger asChild>
                  {/* The span receives tooltip pointer events when the merge button is disabled. */}
                  <span
                    className={cn(
                      'inline-flex min-w-0 shrink focus-within:relative focus-within:z-20 [&>button]:rounded-r-none',
                      primaryDisabled && 'cursor-not-allowed'
                    )}
                  >
                    <Button
                      type="button"
                      variant={mergeVariant}
                      size="toolbar"
                      className="min-w-0 shrink"
                      disabled={primaryDisabled}
                      onClick={() =>
                        autoMerge
                          ? actions.setAutoMerge(presentation)
                          : actions.merge(mergeMethods.defaultMethod, mergeDisabled)
                      }
                    >
                      {actions.mergePending ? (
                        <LoaderCircle className="size-3.5 animate-spin" />
                      ) : (
                        <GitMerge className="size-3.5" />
                      )}
                      {/* Why: only a plain merge may shorten to Merge; auto-merge actions keep their real name. */}
                      <span className={cn('truncate', !autoMerge && '@max-lg:hidden')}>
                        {primaryLabel}
                      </span>
                      {autoMerge ? null : (
                        <span className="hidden @max-lg:inline">
                          {t('auto.components.github.pr.merge.state.bd4f27b50e', 'Merge')}
                        </span>
                      )}
                    </Button>
                  </span>
                </TooltipTrigger>
                <TooltipContent side="bottom" sideOffset={6}>
                  {primaryDisabled && chip.kind === 'checking'
                    ? presentation.tooltip
                    : primaryLabel}
                </TooltipContent>
              </Tooltip>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant={mergeVariant}
                  size="icon-toolbar"
                  disabled={!canMergeWithRepoContext}
                  aria-label={t('auto.components.PullRequestPage.mergeOptions', 'Merge options')}
                >
                  <ChevronDown className="size-3.5" />
                </Button>
              </DropdownMenuTrigger>
            </ButtonGroup>
            <DropdownMenuContent align="end" side="bottom" className="w-52">
              {autoMerge ? (
                <>
                  <DropdownMenuItem
                    disabled={autoMergeDisabled}
                    onSelect={() => actions.setAutoMerge(presentation)}
                  >
                    <GitMerge className="size-4" />
                    {autoMerge.label}
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                </>
              ) : null}
              {mergeMethods.methods.map((method) => (
                <DropdownMenuItem
                  key={method}
                  disabled={mergeDisabled}
                  onSelect={() => actions.merge(method, mergeDisabled)}
                >
                  <GitMerge className="size-4" />
                  {getPullRequestMergeMethodLabel(method, t)}
                </DropdownMenuItem>
              ))}
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => openAppHttpLink(item.url)}>
                <ExternalLink className="size-4" />
                {t('auto.components.PullRequestPage.7df8d5fc60', 'Open GitHub merge box')}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </>
      )
  }

  const needsRepo = localState !== 'merged' && localState !== 'closed' && !canMergeWithRepoContext
  const labelNode = <span className="min-w-0 truncate text-foreground">{label}</span>

  return (
    <div className="flex h-11 shrink-0 items-center gap-2 border-b border-border/60 bg-muted/30 px-6 text-[13px]">
      <span className={cn('size-2 shrink-0 rounded-full', dotClass)} aria-hidden />
      {tooltip ? (
        <Tooltip>
          <TooltipTrigger asChild>{labelNode}</TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={6}>
            {tooltip}
          </TooltipContent>
        </Tooltip>
      ) : (
        labelNode
      )}
      {needsRepo ? (
        <span className="min-w-0 shrink-[2] truncate text-muted-foreground">
          {t('auto.components.PullRequestPage.statusNeedsLocalRepo', 'Needs a local repo')}
        </span>
      ) : null}
      <span className="min-w-0 flex-1" />
      <div className="flex min-w-0 items-center justify-end gap-2">
        {/* Why: narrow strips keep their room for the merge action; the header's Review still approves. */}
        {localState === 'open' && canMergeWithRepoContext ? (
          <PRApprovePopover
            headSha={actions.reviewHeadSha}
            className="@max-2xl:hidden"
            viewerReview={viewerReview}
            ready={approveReady}
            pending={actions.reviewPending}
            onApprove={(body) => actions.submitReview('APPROVE', body)}
          />
        ) : null}
        {trailing}
      </div>
    </div>
  )
}
