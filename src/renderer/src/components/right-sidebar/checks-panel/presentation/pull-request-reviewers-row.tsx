import { Users } from 'lucide-react'
import { GitHubUserAvatar } from '@/components/github/github-user-avatar'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  getHostedReviewPropertiesCacheKey,
  readHostedReviewReviewerCandidates
} from '@/runtime/source-control/reviews/hosted-review-properties-client'
import type { Repo } from '#shared/repository/repo-types'
import type {
  HostedReviewPropertiesParams,
  HostedReviewReviewer
} from '#shared/rpc-contract/source-control/hosted-review-params'
import {
  reviewerKey,
  reviewerRules,
  updateHostedReviewReviewers
} from '../review-data/pull-request-reviewer-edits'
import type { SidebarDetailState } from '../review-data/pull-request-sidebar-detail-state'
import type { PropertyChoices } from './pull-request-property-picker'
import { PullRequestPropertyRow } from './pull-request-property-row'

type Target = HostedReviewPropertiesParams['target']

type PullRequestReviewersRowProps = {
  repo: Repo
  /** The exact review shown; its edits always go to it. */
  target: Target
  author: string | null
  reviewers: SidebarDetailState<HostedReviewReviewer[]>
  canEdit: boolean
  /** Some GitLab plans allow one reviewer, so a pick replaces the current one. */
  allowsMultiple: boolean
  /** The panel the reviewer list must stay inside. */
  boundary: Element | null
  onReload: () => void
}

// The host stops reading people here, so a list this long may be cut short.
const MOST_LISTED_PEOPLE = 1000

const DOT = {
  APPROVED: 'bg-status-success',
  CHANGES_REQUESTED: 'bg-destructive',
  COMMENTED: 'bg-muted-foreground',
  DISMISSED: 'bg-muted-foreground',
  PENDING: 'bg-sidebar inset-ring-[1.5px] inset-ring-muted-foreground'
}

const nameOf = (reviewer: HostedReviewReviewer): string =>
  reviewer.kind === 'team' ? reviewer.slug : reviewer.login

function avatarUrlOf(avatarUrl: string, target: Target): string {
  if (target.provider === 'github') {
    return avatarUrl
  }
  // GitLab sends uploaded pictures as a path. Without a picture, don't look the login up on GitHub.
  return avatarUrl.startsWith('/')
    ? `https://${target.projectRef.host}${avatarUrl}`
    : avatarUrl || 'data:,'
}

function Reviewer({
  reviewer,
  target
}: {
  reviewer: HostedReviewReviewer
  target: Target
}): React.JSX.Element {
  const t = useTranslate()
  const name = nameOf(reviewer)
  // As in GitHub's own list, asking again for a review replaces the last answer.
  const askedAgain = target.provider === 'github' && reviewer.requested
  const state = askedAgain ? 'PENDING' : (reviewer.state ?? 'PENDING')
  const who = { login: name }
  const text = {
    APPROVED: t('pullRequestSidebar.reviewerApproved', '{{login}} approved', who),
    CHANGES_REQUESTED: t(
      'pullRequestSidebar.reviewerAskedChanges',
      '{{login}} requested changes',
      who
    ),
    COMMENTED: t('pullRequestSidebar.reviewerCommented', '{{login}} commented', who),
    DISMISSED: t('pullRequestSidebar.reviewerDismissed', 'Review from {{login}} dismissed', who),
    PENDING: t('pullRequestSidebar.reviewRequested', 'Review requested from {{login}}', who)
  }[state]
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          role="img"
          aria-label={text}
          className="inline-flex h-6 max-w-full min-w-0 items-center gap-2 pr-1"
        >
          <span className="relative flex shrink-0">
            {reviewer.kind === 'team' ? (
              <span className="flex size-5 items-center justify-center rounded-full border border-border/50 bg-muted text-muted-foreground">
                <Users className="size-3" aria-hidden="true" />
              </span>
            ) : (
              <GitHubUserAvatar
                login={reviewer.login}
                avatarUrl={avatarUrlOf(reviewer.avatarUrl, target)}
                className="size-5"
              />
            )}
            <span
              className={cn(
                'absolute -right-0.5 -bottom-0.5 size-2 rounded-full border-[1.5px] border-sidebar',
                DOT[state]
              )}
            />
          </span>
          {/* Names need a panel at least 380px wide. */}
          <span className="hidden truncate @min-[356px]/property:block">{name}</span>
        </span>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {text}
      </TooltipContent>
    </Tooltip>
  )
}

/** The Overview tab's Reviewers row. */
export function PullRequestReviewersRow({
  repo,
  target,
  author,
  reviewers,
  allowsMultiple,
  onReload,
  ...row
}: PullRequestReviewersRowProps): React.JSX.Element {
  const t = useTranslate()
  // GitHub counts the author's own replies as reviews, and won't let them review.
  const isNotAuthor = (reviewer: HostedReviewReviewer): boolean =>
    target.provider !== 'github' ||
    reviewer.kind === 'team' ||
    reviewer.login.toLowerCase() !== author?.toLowerCase()

  const loadChoices = async (): Promise<PropertyChoices<HostedReviewReviewer>> => {
    const { users, teams } = await readHostedReviewReviewerCandidates(repo, target)
    const items: HostedReviewReviewer[] = [
      ...users.map((user) => ({ ...user, kind: 'user', requested: false, state: null }) as const),
      ...(teams ?? []).map(
        (team) => ({ ...team, kind: 'team', requested: true, state: null }) as const
      )
    ]
    const incomplete =
      users.length >= MOST_LISTED_PEOPLE || (target.provider === 'github' && !teams)
    return {
      items: items.filter(isNotAuthor),
      note: incomplete
        ? t('pullRequestSidebar.someReviewersNotListed', 'Some reviewers not listed')
        : undefined
    }
  }

  return (
    <PullRequestPropertyRow
      {...row}
      icon={Users}
      label={t('auto.components.PullRequestPage.00d3be6bcd', 'Reviewers')}
      state={reviewers}
      skeletons={['mr-1 size-5', 'mr-1 size-5']}
      reviewKey={getHostedReviewPropertiesCacheKey(repo, target)}
      kind={{
        copy: {
          edit: t('pullRequestSidebar.editReviewers', 'Edit reviewers'),
          search: t('pullRequestSidebar.searchReviewers', 'Search reviewers'),
          loading: t('auto.components.PullRequestPage.acbd110867', 'Loading reviewers'),
          loadFailed: t('pullRequestSidebar.couldNotLoadReviewers', "Couldn't load reviewers"),
          saveFailed: t('pullRequestSidebar.couldNotUpdateReviewers', "Couldn't update reviewers"),
          none: t('pullRequestSidebar.noReviewers', 'No reviewers')
        },
        logins: true,
        // A submitted review stays on the pull request, so there is nothing to take off.
        describe: (reviewer) => ({
          key: reviewerKey(reviewer),
          name: nameOf(reviewer),
          fixed: !reviewer.requested
        })
      }}
      rules={reviewerRules}
      single={!allowsMultiple}
      isShown={isNotAuthor}
      renderValue={(reviewer) => (
        <Reviewer key={reviewerKey(reviewer)} reviewer={reviewer} target={target} />
      )}
      loadChoices={loadChoices}
      save={(changes) => updateHostedReviewReviewers(repo, target, changes)}
      // The overall decision is read with the reviewers, so both come from one fresh read.
      onSaved={onReload}
      onReload={onReload}
    />
  )
}
