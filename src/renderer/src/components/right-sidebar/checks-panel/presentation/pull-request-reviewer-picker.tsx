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
  const toggle = (row: GitHubAssignableUser) => {
    const reviewer = byLogin.get(row.login.toLowerCase())
    if (reviewer) {
      onToggle(reviewer)
    }
  }
  return (
    <ReviewerPickerBody
      open
      submitting={busy}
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
      activeReviewerIndex={Math.min(active, Math.max(0, actionable.length - 1))}
      selectedReviewerLogins={selected}
      lockedLogins={locked}
      addDisabled={!allowsMultiple && requestedCount > 0}
      showSuggestionReason={false}
      onOpenChange={(next) => !next && onClose()}
      onInputChange={(value) => {
        setInput(value)
        setActive(0)
      }}
      onActiveIndexChange={setActive}
      onEnter={() => {
        const row = actionable[active]
        if (row) {
          toggle(row)
        }
      }}
      onRequestReviewer={toggle}
    />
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
  // GitHub lists the author's own replies as reviews; they aren't a reviewer of their own change.
  const authorKey = author?.toLowerCase()
  const confirmed = reviewers.filter(
    (r) => !(r.kind === 'user' && !r.requested && r.login.toLowerCase() === authorKey)
  )
  const inline = useInlineReviewers({ repo, target, confirmed, onReload: onReloadAccess })
  return (
    <ReviewersPropertyRow
      {...row}
      repo={repo}
      inline={{
        shown: inline.shown,
        canEdit: canRequest && row.review.state !== 'merged',
        onOpen: inline.loadChoices,
        picker: (
          <SidebarReviewerPicker
            shown={inline.shown}
            choices={inline.choices}
            author={author}
            allowsMultiple={allowsMultiple}
            busy={inline.busy}
            onToggle={inline.toggle}
            onClose={() => {}}
          />
        )
      }}
    />
  )
}
