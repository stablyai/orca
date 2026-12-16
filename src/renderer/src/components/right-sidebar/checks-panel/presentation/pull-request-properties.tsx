import React from 'react'
import { ArrowRight, CircleDot, FileText, GitBranch } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { SkeletonBar } from '@/components/ui/skeleton-bar'
import { useTranslate } from '@/i18n/use-translate'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { issueCacheKey } from '@/store/github/cache/cache-identity'
import { githubProjectHost } from '../../../../../../shared/github/projects/project-identity'
import { getWorktreeGitHubIssueRepository } from '../../../../../../shared/worktree/github-issue-repository'
import type { GitHubWorkItemDetails } from '../../../../../../shared/github/work-items/work-item-types'
import { ChecksPropertyRow } from './pull-request-checks-property-row'
import { ConflictsPropertyRow } from './pull-request-conflicts-row'
import { ReviewersPropertyRow } from './pull-request-reviewers-row'
import { LabelsPropertyRow } from './pull-request-labels-row'
import { InlineReviewersPropertyRow } from './pull-request-reviewer-picker'
import type { HostedReviewAccess } from '../review-data/use-hosted-review-access'
import type {
  HostedReviewLabel,
  HostedReviewPropertiesParams
} from '../../../../../../shared/rpc-contract/source-control/hosted-review-params'
import { PropertyGrid, PropertyRow } from './pull-request-property-grid'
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
  access: HostedReviewAccess | null
  accessError: boolean
  accessLoading: boolean
  onReloadAccess: () => void
  onLabelsSaved: (labels: HostedReviewLabel[]) => void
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

/** One label edit owner per exact review: the same number in another repository is another owner. */
function labelsOwnerKey(model: Model): string {
  const review = model.activeReview
  const prRepo = review?.githubRepository ?? model.pr?.prRepo
  const where = review?.gitlabProject
    ? `${review.gitlabProject.host}/${review.gitlabProject.path}`
    : prRepo
      ? `${githubProjectHost(prRepo.host)}/${prRepo.owner}/${prRepo.repo}`
      : ''
  // Writes bind to the repo and target known at mount; access changes never rebuild the owner.
  return `labels:${model.repo?.id}:${review?.provider}:${where}:${review?.number}`
}

function reviewTarget(model: Model): HostedReviewPropertiesParams['target'] | null {
  const review = model.activeReview
  const prRepo = review?.githubRepository ?? model.pr?.prRepo
  if (review?.provider === 'gitlab' && review.gitlabProject) {
    return { provider: 'gitlab', number: review.number, projectRef: review.gitlabProject }
  }
  return review?.provider === 'github' && prRepo
    ? {
        provider: 'github',
        number: review.number,
        prRepo: { ...prRepo, host: githubProjectHost(prRepo.host) }
      }
    : null
}

function reviewersRow(p: Props): React.JSX.Element | null {
  const { model } = p
  const review = model.activeReview
  if (!review) {
    return null
  }
  const base = {
    review,
    details: p.details,
    detailsLoading: p.detailsLoading,
    detailsError: p.detailsError,
    onRetry: p.onReloadDetails,
    onReviewersChanged: p.onReloadDetails
  }
  const access = p.access && p.access !== 'legacy' ? p.access : null
  const target = reviewTarget(model)
  // Without the exact snapshot (older servers, overflowing lists) the details read and dialog editor stay.
  return access?.reviewers && model.repo && target ? (
    <InlineReviewersPropertyRow
      key={`reviewers:${labelsOwnerKey(model)}`}
      {...base}
      repo={model.repo}
      target={target}
      reviewers={access.reviewers}
      author={access.author ?? null}
      canRequest={access.canRequestReviewers === true}
      allowsMultiple={access.allowsMultipleReviewers}
      onReloadAccess={p.onReloadAccess}
    />
  ) : (
    <ReviewersPropertyRow
      {...base}
      repo={model.repo}
      // Without details (GitLab) the access read is what is loading or failing.
      detailsLoading={p.detailsLoading || (!p.details && p.accessLoading)}
      detailsError={p.detailsError ?? (!p.details && p.accessError ? 'error' : null)}
      onRetry={p.detailsError ? p.onReloadDetails : p.onReloadAccess}
    />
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
      {showChecks && <ChecksPropertyRow {...{ model, coldChecks, fixChecksAction }} />}
      {model.activeConflictReview && <ConflictsPropertyRow model={model} />}
      {model.activeReview && reviewersRow(p)}
      {model.activeReview && (
        <LabelsPropertyRow
          key={labelsOwnerKey(model)}
          repo={model.repo}
          review={model.activeReview}
          prRepo={model.activeReview.githubRepository ?? model.pr?.prRepo ?? null}
          access={p.access}
          fallbackNames={p.details?.item.labels ?? null}
          loading={p.detailsLoading || p.accessLoading}
          error={Boolean(p.detailsError) || p.accessError}
          onRetry={p.onReloadAccess}
          onSaved={p.onLabelsSaved}
          onSaveFailed={p.onReloadAccess}
        />
      )}
      <IssueRow model={model} />
    </PropertyGrid>
  )
}
