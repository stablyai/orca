import React, { useRef } from 'react'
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
import {
  getGitHubPRMergeChip,
  resolveGitHubPRMergeState,
  type HostedReviewMergeTone
} from '../../../../../shared/github/pull-requests/merge/pull-request-merge-state'
import { getBrokenChecks } from '../../../../../shared/source-control/checks/pr-checks-fix-prompt'
import { useTranslate } from '@/i18n/use-translate'
import { getPullRequestMergeMethodLabel } from '@/components/github/pull-request-confirmation-copy'
import type { GitHubWorkItem } from '../../../../../shared/github/work-items/work-item-types'
import type { PRCheckDetail } from '../../../../../shared/github/checks/check-types'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { getSolidStateTone } from '../presentation/state-badge'
import type { PullRequestStateActions } from './pull-request-state-actions'
import {
  useGitHubPRMergeabilityRecheck,
  type GitHubPRMergeabilityReadTarget
} from '@/components/github/use-github-pr-mergeability-recheck'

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
  canFixChecks,
  fixChecksPending,
  onFixChecks,
  mergeabilityTarget = null,
  mergeabilityBaseSha
}: {
  item: GitHubWorkItem
  localState: GitHubWorkItem['state']
  checks: PRCheckDetail[]
  actions: PullRequestStateActions
  /** Fix checks launches an agent in a registered repo; without one the action is unavailable. */
  canFixChecks: boolean
  /** A Fix checks request or launch is in flight. */
  fixChecksPending: boolean
  onFixChecks: () => void
  /** Where to re-read this PR while GitHub is still computing its mergeability. */
  mergeabilityTarget?: GitHubPRMergeabilityReadTarget | null
  /** The base commit the shown mergeability was computed against; a moved base drops a shared answer. */
  mergeabilityBaseSha?: string
}): React.JSX.Element {
  const t = useTranslate()
  const stripRef = useRef<HTMLDivElement>(null)
  const rechecked = useGitHubPRMergeabilityRecheck(
    { ...item, baseSha: mergeabilityBaseSha, state: localState },
    mergeabilityTarget,
    stripRef
  )
  const actionItem = { ...item, ...rechecked, state: localState }
  const { canMutateState, canMergeWithRepoContext, mergeMethods } = actions

  // Why: merged, closed and draft reuse the header chip's fill so both read as the same state.
  let dotClass = getSolidStateTone(actionItem)
  let label: string
  let tooltip: string | null = null
  let trailing: React.ReactNode = null
  const brokenCount = getBrokenChecks(checks).length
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
    const presentation = presentGitHubPRMergeState(actionItem, t)
    const chip = getGitHubPRMergeChip(resolveGitHubPRMergeState(actionItem).kind, actionItem)
    dotClass = DOT_TONE[brokenCount > 0 ? 'danger' : chip.tone]
    label =
      brokenCount > 0
        ? t('auto.components.PullRequestPage.statusChecksFailing', '{{count}} checks failing', {
            count: brokenCount,
            defaultValue_one: '{{count}} check failing'
          })
        : presentation.label
    tooltip = presentation.tooltip
    const mergeDisabled =
      !canMergeWithRepoContext || actions.mergePending || !presentation.directMergeAvailable
    const autoMerge = presentation.autoMergeAction
    const primaryDisabled =
      !canMergeWithRepoContext || actions.mergePending || (!autoMerge && mergeDisabled)
    const primaryLabel =
      autoMerge?.label ?? getPullRequestMergeMethodLabel(mergeMethods.defaultMethod, t)
    // Why: with failing checks, Fix checks is the primary and a green merge would read as safe.
    const mergeVariant = brokenCount > 0 ? 'outline' : 'merge'
    trailing =
      chip.kind === 'conflicts' && brokenCount === 0 ? (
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
                </TooltipTrigger>
                <TooltipContent side="bottom" sideOffset={6}>
                  {primaryLabel}
                </TooltipContent>
              </Tooltip>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant={mergeVariant}
                  size="icon-toolbar"
                  // While checking, the chevron still opens the menu but reads as part of the dimmed control.
                  data-checking={presentation.checking || undefined}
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
                    disabled={!canMergeWithRepoContext || actions.mergePending}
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
    <div
      ref={stripRef}
      className="flex h-11 shrink-0 items-center gap-2 border-b border-border/60 bg-muted/30 px-6 text-[13px]"
    >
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
      <div className="flex min-w-0 items-center justify-end gap-2 [&_[data-checking]]:opacity-50">
        {trailing}
      </div>
    </div>
  )
}
