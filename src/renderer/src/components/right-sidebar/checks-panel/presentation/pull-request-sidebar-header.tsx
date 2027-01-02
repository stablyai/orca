import type React from 'react'
import { GitHubUserAvatar } from '@/components/github/github-user-avatar'
import { DetachedHeadBadge } from '@/components/source-control/DetachedHeadBadge'
import {
  localizedHostedReviewCopy,
  resolveSupportedHostedReviewCopyProvider
} from '@/i18n/hosted-review-localized-copy'
import { uiDateTimeFormat } from '@/i18n/ui-intl-formatters'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useNow } from '@/lib/window-activity/use-now'
import type { HostedReviewInfo } from '#shared/source-control/hosted-review/hosted-review-contracts'
import { formatPrCommentRelativeTime } from '#shared/source-control/review-comments/pr-comment-time'
import {
  getTerminalUrlOrcaBrowserHint,
  getTerminalUrlSystemBrowserHint
} from '@/components/terminal-pane/links/terminal-link-open-hints'
import { HostedReviewActionError } from '@/components/right-sidebar/hosted-review/provider-actions/HostedReviewStateActions'
import { PullRequestPrimaryButton } from '@/components/right-sidebar/hosted-review/provider-actions/pull-request-primary-button'
import type { PullRequestHeaderActions } from '@/components/right-sidebar/hosted-review/provider-actions/use-pull-request-header-actions'
import type { ChecksPanelHostedReviewModifierDestination } from '../review-actions/checks-panel-hosted-review-click-routing'
import { PullRequestBranchLine } from './pull-request-branch-line'
import { PullRequestHeaderMenu, type PullRequestLinkActions } from './pull-request-header-menu'
import { PullRequestHeaderTitle, type PullRequestTitleEdit } from './pull-request-header-title'

const FULL_DATE: Intl.DateTimeFormatOptions = { dateStyle: 'medium', timeStyle: 'short' }

function OpenedTime({ createdAt }: { createdAt: string }): React.JSX.Element | null {
  const t = useTranslate()
  const locale = useIntlLocale()
  const age = formatPrCommentRelativeTime(createdAt, useNow(60_000), t)
  if (!age) {
    return null
  }
  const date = uiDateTimeFormat(FULL_DATE, locale).format(new Date(createdAt))
  return (
    <time
      dateTime={createdAt}
      title={t('pullRequestSidebar.openedAt', 'Opened {{date}}', { date })}
      className="shrink-0 not-first:before:mr-2 not-first:before:content-['|']"
    >
      {age}
    </time>
  )
}

export type PullRequestSidebarHeaderProps = {
  review: Pick<HostedReviewInfo, 'provider' | 'number' | 'title' | 'url'>
  author: { login: string; avatarUrl?: string | null } | null
  createdAt: string | null
  headBranch: string | null
  baseBranch: string | null
  detachedHead: React.ComponentProps<typeof DetachedHeadBadge>['display'] | null
  /** Replaces the number when the workspace has several reviews to pick from. */
  pickerSlot?: React.ReactNode
  titleEdit: PullRequestTitleEdit | null
  titleInputRef: React.RefObject<HTMLInputElement | null>
  isRefreshing: boolean
  onRefresh: () => void
  onOpen: (event: React.MouseEvent<HTMLButtonElement>) => void
  modifierHintDestination: ChecksPanelHostedReviewModifierDestination
  links: PullRequestLinkActions
  actions: PullRequestHeaderActions
  /** The panel that menus and tooltips stay inside. */
  boundary: Element | null
}

/** The top of the Pull request page: number or picker, actions, title, author and branches. */
export function PullRequestSidebarHeader({
  review,
  author,
  createdAt,
  headBranch,
  baseBranch,
  detachedHead,
  pickerSlot,
  titleEdit,
  titleInputRef,
  isRefreshing,
  onRefresh,
  onOpen,
  modifierHintDestination,
  links,
  actions,
  boundary
}: PullRequestSidebarHeaderProps): React.JSX.Element {
  const t = useTranslate()
  const isGitLab = review.provider === 'gitlab'
  const numberLabel = `${isGitLab ? '!' : '#'}${review.number}`
  const { providerName, shortLabel, reviewLabel } = localizedHostedReviewCopy(
    resolveSupportedHostedReviewCopyProvider(review.provider),
    t
  )
  const openOnHost = t(
    'auto.components.right.sidebar.ChecksPanel.5c88c6db07',
    'Open on {{value0}}',
    { value0: providerName }
  )
  const modifierHint =
    modifierHintDestination &&
    (modifierHintDestination === 'orca'
      ? getTerminalUrlOrcaBrowserHint()
      : getTerminalUrlSystemBrowserHint())
  const openLabel = modifierHint ? `${openOnHost}. ${modifierHint}` : openOnHost
  return (
    <div className="flex flex-col px-3 pt-3 pb-2 text-[13px] leading-5">
      <div
        className={cn(actions.actionError ? 'mb-1.5' : 'mb-3', 'flex flex-wrap items-center gap-2')}
      >
        {/* Grows far faster than the main button, which fills the row only once it wraps. */}
        <div className="flex h-8 min-w-0 grow-[99999] items-center">
          {pickerSlot ?? (
            <button
              type="button"
              className="cursor-pointer rounded text-muted-foreground tabular-nums outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
              title={openLabel}
              onClick={onOpen}
            >
              {numberLabel}
            </button>
          )}
        </div>
        <PullRequestHeaderMenu
          isGitLab={isGitLab}
          url={review.url}
          shortLabel={shortLabel}
          numberLabel={numberLabel}
          providerName={providerName}
          isRefreshing={isRefreshing}
          onRefresh={onRefresh}
          links={links}
          boundary={boundary}
        />
        <PullRequestPrimaryButton
          header={actions}
          reviewLabel={reviewLabel}
          boundary={boundary}
          className="flex-[1_0_auto]"
        />
      </div>
      {actions.actionError && (
        <div className="mb-3 min-w-0 leading-normal" role="alert">
          <HostedReviewActionError message={actions.actionError} />
        </div>
      )}
      <PullRequestHeaderTitle
        title={review.title}
        openLabel={openLabel}
        onOpen={onOpen}
        edit={titleEdit}
        inputRef={titleInputRef}
      />
      {(author || createdAt) && (
        <div className="mt-2 flex h-6 min-w-0 items-center gap-2 whitespace-nowrap text-muted-foreground">
          {author && (
            <>
              {/* Only GitHub logins have a GitHub avatar to fall back to. */}
              <GitHubUserAvatar
                login={review.provider === 'github' ? author.login : ''}
                name={author.login}
                avatarUrl={author.avatarUrl}
                className="size-5"
              />
              <span className="min-w-0 truncate" title={author.login}>
                {author.login}
              </span>
            </>
          )}
          {createdAt && <OpenedTime createdAt={createdAt} />}
        </div>
      )}
      {headBranch && (
        <div className="mt-1">
          <PullRequestBranchLine head={headBranch} base={baseBranch} boundary={boundary} />
        </div>
      )}
      {detachedHead && (
        <div className="mt-2 flex">
          <DetachedHeadBadge display={detachedHead} side="bottom" />
        </div>
      )}
    </div>
  )
}
