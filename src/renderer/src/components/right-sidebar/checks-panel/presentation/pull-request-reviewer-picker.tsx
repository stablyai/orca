import React, { useRef, useState } from 'react'
import { ReviewerPickerBody } from '@/components/pull-request-page/reviewers/picker'
import {
  filterGitHubPRReviewerCandidates,
  getGitHubPRReviewerQueryState
} from '@/components/github/github-pr-reviewer-candidate-filter'
import { useTranslate } from '@/i18n/use-translate'
import type { GitHubAssignableUser } from '../../../../../../shared/github/pull-requests/pull-request-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type {
  HostedReviewPropertiesParams,
  HostedReviewReviewer,
  HostedReviewReviewerCandidates
} from '../../../../../../shared/rpc-contract/source-control/hosted-review-params'
import { useInlineReviewers } from '../review-data/use-inline-reviewers'
import { ReviewersPropertyRow } from './pull-request-reviewers-row'
import {
  trackPullRequestPageAction,
  usePullRequestSurface
} from '../pull-request-sidebar-telemetry'

function rowOf(reviewer: HostedReviewReviewer, teamLabel: string): GitHubAssignableUser {
  return reviewer.kind === 'team'
    ? // An empty picture URL would fall back to a fetch by login, which a team doesn't have.
      { login: reviewer.combinedSlug, name: teamLabel, avatarUrl: 'data:,' }
    : { login: reviewer.login, name: null, avatarUrl: reviewer.avatarUrl }
}

/** The searchable reviewer picker with a check column: check to request, uncheck to remove. */
export function SidebarReviewerPicker({
  shown,
  choices,
  author,
  allowsMultiple,
  busy,
  sendingLogins,
  onToggle,
  onClose
}: {
  shown: HostedReviewReviewer[]
  choices: {
    data: HostedReviewReviewerCandidates | null
    loading: boolean
    error: string | null
  }
  author: string | null
  allowsMultiple: boolean
  busy: boolean
  sendingLogins: Set<string>
  onToggle: (reviewer: HostedReviewReviewer) => void
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [input, setInput] = useState('')
  const [active, setActive] = useState(0)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const teamLabel = t('pullRequestSidebar.reviewerTeam', 'Team')
  // Keys by lowercased login or org/slug; a team never collides with a person of the same name.
  const byLogin = new Map<string, HostedReviewReviewer>()
  for (const team of choices.data?.teams ?? []) {
    byLogin.set(team.combinedSlug.toLowerCase(), {
      kind: 'team',
      ...team,
      requested: true,
      state: null
    })
  }
  for (const user of choices.data?.users ?? []) {
    byLogin.set(user.login.toLowerCase(), {
      kind: 'user',
      ...user,
      requested: false,
      state: null
    })
  }
  for (const reviewer of shown) {
    byLogin.set(rowOf(reviewer, teamLabel).login.toLowerCase(), reviewer)
  }
  const authorKey = author?.toLowerCase()
  const current = shown.map((r) => rowOf(r, teamLabel))
  const currentKeys = new Set(current.map((r) => r.login.toLowerCase()))
  const others = [...byLogin.values()]
    .map((r) => rowOf(r, teamLabel))
    .filter((r) => !currentKeys.has(r.login.toLowerCase()) && r.login.toLowerCase() !== authorKey)
  const queryState = getGitHubPRReviewerQueryState(input)
  const suggested = filterGitHubPRReviewerCandidates({ candidates: current, queryState })
  const everyone = filterGitHubPRReviewerCandidates({ candidates: others, queryState })
  const actionable = [...suggested, ...everyone]
  const selected = new Set(
    shown
      .filter((r) => r.requested || r.state != null)
      .map((r) => rowOf(r, teamLabel).login.toLowerCase())
  )
  const locked = new Set(
    shown
      .filter((r) => r.kind === 'user' && !r.requested && r.state != null)
      .map((r) => rowOf(r, teamLabel).login.toLowerCase())
  )
  const requestedCount = shown.filter((r) => r.requested).length
  const addDisabled = !allowsMultiple && requestedCount > 0
  const activeIndex = Math.min(active, Math.max(0, actionable.length - 1))
  // Enter goes through the same rules as a click on the row.
  const toggle = (row: GitHubAssignableUser) => {
    const key = row.login.toLowerCase()
    const reviewer = byLogin.get(key)
    if (reviewer && !busy && !locked.has(key) && !(addDisabled && !selected.has(key))) {
      onToggle(reviewer)
    }
  }
  return (
    <div className="flex max-h-[420px] flex-col overflow-hidden">
      {/* With reviewers listed the body never shows its empty state, so a failed load needs a line. */}
      {choices.error && shown.length > 0 && (
        <div className="px-3 pt-2 text-xs text-destructive">{choices.error}</div>
      )}
      <ReviewerPickerBody
        open
        submitting={false}
        rowsBusy={busy}
        sendingLogins={sendingLogins}
        canRequestReview
        reviewerInput={input}
        reviewerInputRef={inputRef}
        reviewerMetadataLoading={choices.loading && !choices.data}
        reviewerMetadataError={choices.error}
        hasReviewerMetadata={Boolean(choices.data) || shown.length > 0}
        filteredReviewerCandidates={actionable}
        suggestedReviewerRows={suggested}
        everyoneElseReviewerRows={everyone}
        actionableReviewerRows={actionable}
        activeReviewerIndex={activeIndex}
        selectedReviewerLogins={selected}
        lockedLogins={locked}
        addDisabled={addDisabled}
        showSuggestionReason={false}
        onOpenChange={(next) => !next && onClose()}
        onInputChange={(value) => {
          setInput(value)
          setActive(0)
        }}
        onActiveIndexChange={setActive}
        onEnter={() => {
          const row = actionable[activeIndex]
          if (row) {
            toggle(row)
          }
        }}
        onRequestReviewer={toggle}
      />
    </div>
  )
}

/** The Reviewers row fed by the exact-review snapshot, editing through the check-column picker. */
export function InlineReviewersPropertyRow({
  repo,
  target,
  reviewers,
  author,
  canRequest,
  allowsMultiple,
  onReloadAccess,
  ...row
}: Omit<React.ComponentProps<typeof ReviewersPropertyRow>, 'inline' | 'repo'> & {
  repo: Repo
  target: HostedReviewPropertiesParams['target']
  reviewers: HostedReviewReviewer[]
  author: string | null
  canRequest: boolean
  allowsMultiple: boolean
  onReloadAccess: () => void
}): React.JSX.Element {
  const surface = usePullRequestSurface()
  // GitHub lists the author's own replies as reviews; they aren't a reviewer of their own change.
  const authorKey = author?.toLowerCase()
  const confirmed = reviewers.filter(
    (r) => !(r.kind === 'user' && !r.requested && r.login.toLowerCase() === authorKey)
  )
  const canEdit = canRequest && row.review.state !== 'merged'
  const inline = useInlineReviewers({
    repo,
    target,
    confirmed,
    snapshot: reviewers,
    canEdit,
    allowsMultiple,
    onReload: onReloadAccess
  })
  return (
    <ReviewersPropertyRow
      {...row}
      repo={repo}
      inline={{
        shown: inline.shown,
        canEdit,
        onOpen: inline.loadChoices,
        picker: (close) => (
          <SidebarReviewerPicker
            shown={inline.shown}
            choices={inline.choices}
            author={author}
            allowsMultiple={allowsMultiple}
            busy={inline.busy}
            sendingLogins={inline.sendingLogins}
            onToggle={(reviewer) => {
              trackPullRequestPageAction({
                surface,
                provider: row.review.provider,
                action: 'edit_reviewers',
                placement: 'properties'
              })
              inline.toggle(reviewer)
            }}
            onClose={close}
          />
        )
      }}
    />
  )
}
