import React from 'react'
import { ArrowRight, CircleDot, FileText, GitBranch, RotateCw, Tag } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { SkeletonBar } from '@/components/ui/skeleton-bar'
import { ProjectLabelChip } from '@/components/github-project/cells/ProjectCellValueEditors'
import { useTranslate } from '@/i18n/use-translate'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { issueCacheKey } from '@/store/github/cache/cache-identity'
import { getWorktreeGitHubIssueRepository } from '../../../../../../shared/worktree/github-issue-repository'
import type { GitHubWorkItemDetails } from '../../../../../../shared/github/work-items/work-item-types'
import { ChecksPropertyRow } from './pull-request-checks-property-row'
import { ConflictsPropertyRow } from './pull-request-conflicts-row'
import { ReviewersPropertyRow } from './pull-request-reviewers-row'
import { COUNT_PILL_STATIC, PropertyGrid, PropertyRow } from './pull-request-property-grid'
import { useWrapFit } from './use-wrap-fit'
import { copyText } from '../review-data/use-pull-request-sidebar-details'
import type { PullRequestPrimaryAiAction } from '../../hosted-review/provider-actions/HostedReviewStateActions'
import type { ChecksPanelActiveContentModel } from './active-content-props'

type Model = Omit<ChecksPanelActiveContentModel, 'titleInputRef'>
type Props = {
  model: Model
  details: GitHubWorkItemDetails | null
  detailsLoading: boolean
  detailsError: string | null
  coldChecks: boolean
  onReloadDetails: () => void
  fixChecksAction?: PullRequestPrimaryAiAction | null
  statusRow?: React.ReactNode
}
const MONO = 'font-mono text-xs text-foreground'

function BranchRow({ model, details, detailsLoading }: Props) {
  const t = useTranslate()
  const head = details?.item.branchName ?? model.pr?.headRefName ?? model.branch
  const base =
    details?.item.baseRefName ?? model.pr?.baseRefName ?? model.activeReview?.baseRefName ?? null
  const { changedFiles, additions, deletions } = details?.item ?? {}
  if (!head) {
    return null
  }
  const onCopy = () => copyText(head, t('pullRequestSidebar.branchCopied', 'Branch copied'))
  return (
    <PropertyRow icon={<GitBranch />} label={t('pullRequestSidebar.branchLabel', 'Branch')}>
      {/* One line: the head truncates first; the base truncates past 45% so the head keeps room. */}
      <span className="flex h-6 min-w-0 flex-1 items-center gap-1.5">
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              aria-label={t('pullRequestSidebar.copyBranch', 'Click to copy branch name')}
              onClick={onCopy}
              className={`min-w-0 cursor-pointer truncate rounded text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring ${MONO}`}
            >
              {head}
            </button>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={4} className="max-w-72 break-all">
            {head}
          </TooltipContent>
        </Tooltip>
        {base && (
          <Tooltip>
            <TooltipTrigger asChild>
              <span
                className={`inline-flex max-w-[45%] shrink-0 items-center gap-1 whitespace-nowrap ${MONO}`}
              >
                <ArrowRight className="size-3 shrink-0" />
                <span className="truncate">{base}</span>
              </span>
            </TooltipTrigger>
            <TooltipContent side="bottom" sideOffset={4} className="max-w-72 break-all">
              {base}
            </TooltipContent>
          </Tooltip>
        )}
        {changedFiles != null ? (
          <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-xs tabular-nums">
            <span className="inline-flex items-center gap-1 text-muted-foreground">
              <FileText className="size-3" />
              {changedFiles}
            </span>
            <span className="text-[color:var(--git-decoration-added)]">+{additions ?? 0}</span>
            <span className="text-[color:var(--git-decoration-deleted)]">-{deletions ?? 0}</span>
          </span>
        ) : (
          detailsLoading && <SkeletonBar tone="muted" className="h-3 w-28 shrink-0" />
        )}
      </span>
    </PropertyRow>
  )
}

function LabelsRow({ details, detailsLoading, detailsError, onReloadDetails }: Props) {
  const t = useTranslate()
  const labels = details?.item.labels ?? []
  const { measureRef, fit } = useWrapFit(2, labels.join('\n'))
  const label = t('pullRequestSidebar.labelsLabel', 'Labels')
  if (!details) {
    return detailsLoading || detailsError ? (
      <PropertyRow icon={<Tag />} label={label}>
        {detailsLoading ? (
          <SkeletonBar tone="muted" className="h-3 w-[88px]" />
        ) : (
          <>
            <span className="text-muted-foreground">
              {t('pullRequestSidebar.labelsLoadFailed', "Couldn't load labels")}
            </span>
            <Button type="button" variant="ghost" size="xs" onClick={onReloadDetails}>
              <RotateCw className="size-3" />
              {t('pullRequestSidebar.retry', 'Retry')}
            </Button>
          </>
        )}
      </PropertyRow>
    ) : null
  }
  if (!labels.length) {
    return null
  }
  // Two lines at most; the last slot left on line two holds the +N pill.
  const visible =
    fit === null || fit >= labels.length ? labels : labels.slice(0, Math.max(1, fit - 1))
  const hidden = labels.slice(visible.length)
  return (
    <PropertyRow icon={<Tag />} label={label}>
      <span className="relative flex min-w-0 flex-1 flex-wrap items-center gap-x-1">
        <span
          ref={measureRef}
          aria-hidden
          className="pointer-events-none invisible absolute inset-x-0 top-0 flex flex-wrap items-center gap-x-1"
        >
          {labels.map((name) => (
            <ProjectLabelChip key={name} data-fit-item size="md" label={{ name, color: '' }} />
          ))}
        </span>
        {visible.map((name) => (
          <ProjectLabelChip key={name} size="md" title={name} label={{ name, color: '' }} />
        ))}
        {hidden.length > 0 && (
          <span className={COUNT_PILL_STATIC} title={hidden.join(', ')}>
            +{hidden.length}
          </span>
        )}
      </span>
    </PropertyRow>
  )
}

function IssueRow({ model }: { model: Model }) {
  const t = useTranslate()
  const wt = model.activeWorktree
  const repo = model.repo
  const cacheKey =
    repo && wt?.linkedIssue
      ? issueCacheKey(
          repo.path,
          repo.id,
          wt.linkedIssue,
          model.settings,
          repo.connectionId,
          repo.executionHostId,
          true,
          getWorktreeGitHubIssueRepository(wt)
        )
      : ''
  const cached = useAppStoreKey('issueCache', (cache) => (cacheKey ? cache[cacheKey]?.data : null))
  const linear = wt?.linkedLinearIssue
  const id = wt?.linkedIssue
    ? `#${wt.linkedIssue}`
    : wt?.linkedGitLabIssue
      ? `#${wt.linkedGitLabIssue}`
      : linear
  if (!id) {
    return null
  }
  const orgKey = wt?.linkedLinearIssueOrganizationUrlKey
  const url = wt?.linkedIssue
    ? cached?.url
    : !wt?.linkedGitLabIssue && linear && orgKey
      ? `https://linear.app/${orgKey}/issue/${linear}`
      : undefined
  const text = (
    <>
      <span className="whitespace-nowrap text-muted-foreground">{id}</span>
      {cached?.title && <span className="text-foreground"> {cached.title}</span>}
    </>
  )
  return (
    <PropertyRow icon={<CircleDot />} label={t('pullRequestSidebar.issueLabel', 'Issue')}>
      {url ? (
        <button
          type="button"
          className="min-w-0 cursor-pointer rounded text-left leading-6 hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          onClick={(e) => openAppHttpLink(url, { event: e })}
        >
          {text}
        </button>
      ) : (
        <span className="min-w-0 leading-6">{text}</span>
      )}
    </PropertyRow>
  )
}

export function PullRequestProperties(p: Props): React.JSX.Element {
  const { model, coldChecks, fixChecksAction } = p
  const showChecks =
    !model.activeConflictReview ||
    model.checks.length > 0 ||
    Boolean(model.gitLabPipelineCheck) ||
    coldChecks ||
    Boolean(model.checksError && !model.manualRefreshError)
  return (
    <PropertyGrid>
      <BranchRow {...p} />
      {p.statusRow}
      {showChecks && (
        <div className="col-span-2 -mx-2">
          <ChecksPropertyRow {...{ model, coldChecks, fixChecksAction }} />
        </div>
      )}
      {model.activeConflictReview && <ConflictsPropertyRow model={model} />}
      {model.activeReview && (
        <ReviewersPropertyRow
          review={model.activeReview}
          repo={model.repo}
          details={p.details}
          detailsLoading={p.detailsLoading}
          detailsError={p.detailsError}
          onRetry={p.onReloadDetails}
          onReviewersChanged={p.onReloadDetails}
        />
      )}
      <LabelsRow {...p} />
      <IssueRow model={model} />
    </PropertyGrid>
  )
}
