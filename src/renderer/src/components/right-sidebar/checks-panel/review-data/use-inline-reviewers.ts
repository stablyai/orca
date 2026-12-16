import { useEffect, useRef, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { localizedHostedReviewCopy } from '@/i18n/hosted-review-localized-copy'
import {
  classifyHostedReviewWriteFailure,
  toastHostedReviewWriteFailure
} from '../../hosted-review/provider-actions/hosted-review-write-failure'
import { codeHostErrorText } from '@/lib/source-control/remote/code-host-error-copy'
import { gitLabApiFor } from '@/runtime/repository-gitlab/gitlab-owner-api'
import {
  readHostedReviewProperties,
  readHostedReviewReviewerCandidates
} from '@/runtime/source-control/reviews/hosted-review-properties-client'
import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type {
  HostedReviewPropertiesParams,
  HostedReviewReviewer,
  HostedReviewReviewerCandidates
} from '../../../../../../shared/rpc-contract/source-control/hosted-review-params'
import {
  applyReviewerChanges,
  PullRequestReviewerEdits,
  reviewerKey,
  type ReviewerChange
} from './pull-request-reviewer-edits'
import { callSidebarGitHub } from './use-pull-request-sidebar-details'

type Target = HostedReviewPropertiesParams['target']

/** Carries the provider's error code so the shared mapping can tell refusals from outages. */
class ReviewerWriteError extends Error {
  constructor(
    message: string,
    readonly errorCode?: string
  ) {
    super(message)
  }
}

function failureOf(result: { error?: string; errorCode?: unknown }): ReviewerWriteError {
  const code = typeof result.errorCode === 'string' ? result.errorCode : undefined
  return new ReviewerWriteError(codeHostErrorText(result) ?? result.error ?? '', code)
}

function writeReviewer(repo: Repo, target: Target) {
  return async (change: ReviewerChange): Promise<void> => {
    if (target.provider === 'github') {
      const who =
        change.reviewer.kind === 'team' ? change.reviewer.combinedSlug : change.reviewer.login
      const params = { prNumber: target.number, reviewers: [who], prRepo: target.prRepo }
      const result = change.on
        ? await callSidebarGitHub(
            repo,
            'github.requestPRReviewers',
            params,
            window.api.gh.requestPRReviewers,
            { ownerRepo: target.prRepo }
          )
        : await callSidebarGitHub(
            repo,
            'github.removePRReviewers',
            params,
            window.api.gh.removePRReviewers,
            { ownerRepo: target.prRepo }
          )
      if (!result.ok) {
        throw failureOf(result)
      }
      return
    }
    // GitLab replaces the whole set by id, so it starts from a complete read taken right now.
    const fresh = (await readHostedReviewProperties(repo, target)).reviewers
    if (!fresh || change.reviewer.kind !== 'user' || typeof change.reviewer.id !== 'number') {
      throw new Error('The reviewer list is incomplete; reload and try again.')
    }
    const ids = new Set(
      fresh.flatMap((r) => (r.kind === 'user' && r.requested && r.id ? [r.id] : []))
    )
    if (change.on) {
      ids.add(change.reviewer.id)
    } else {
      ids.delete(change.reviewer.id)
    }
    const result = await gitLabApiFor({
      repoPath: repo.path,
      repoOwnerExecutionHostId: getRepoExecutionHostId(repo)
    }).updateMRReviewers({
      repoPath: repo.path,
      repoId: repo.id,
      iid: target.number,
      reviewerIds: [...ids],
      projectRef: target.projectRef
    })
    if (!result.ok) {
      throw failureOf(result)
    }
  }
}

/** The Reviewers row's edits against one exact review, plus choices loaded when the picker opens. */
export function useInlineReviewers(args: {
  repo: Repo
  target: Target
  confirmed: HostedReviewReviewer[]
  /** The snapshot as read; a new one means written changes are now part of it. */
  snapshot: HostedReviewReviewer[]
  canEdit: boolean
  allowsMultiple: boolean
  /** Re-read the snapshot: after every settled batch and after a failure whose outcome is unknown. */
  onReload: () => void
}) {
  const t = useTranslate()
  // Pending changes live in state: a view read off the mutable owner could be memoized stale.
  const [editState, setEditState] = useState<{ changes: ReviewerChange[]; sending: string[] }>({
    changes: [],
    sending: []
  })
  const [edits] = useState(
    () =>
      new PullRequestReviewerEdits({
        write: writeReviewer(args.repo, args.target),
        onChange: setEditState,
        onSettled: () => {},
        onFailed: () => {}
      })
  )
  const shown = applyReviewerChanges(args.confirmed, editState.changes)
  const failedCopy = t('pullRequestSidebar.reviewersSaveFailed', "Couldn't update reviewers")
  useEffect(() => {
    edits.setHandlers({
      onSettled: args.onReload,
      onFailed: (retry, failure) => {
        args.onReload()
        toastHostedReviewWriteFailure(
          failedCopy,
          classifyHostedReviewWriteFailure(failure, {
            reviewLabel: localizedHostedReviewCopy(args.target.provider, t).reviewLabel,
            hostName: args.target.provider === 'gitlab' ? 'GitLab' : 'GitHub'
          }),
          retry
        )
      },
      canRetry: (change) =>
        args.canEdit &&
        (args.allowsMultiple ||
          !change.on ||
          !shown.some((r) => r.requested && reviewerKey(r) !== change.key))
    })
  })
  useEffect(() => {
    edits.rebase()
  }, [edits, args.snapshot])
  useEffect(() => {
    edits.mount()
    return () => edits.dispose()
  }, [edits])
  const [choices, setChoices] = useState<{
    data: HostedReviewReviewerCandidates | null
    loading: boolean
    error: string | null
  }>({ data: null, loading: false, error: null })
  const seq = useRef(0)
  const loadFailed = t('pullRequestSidebar.reviewersLoadFailed', "Couldn't load reviewers")
  const loadChoices = () => {
    const mine = ++seq.current
    setChoices((x) => ({ ...x, loading: true, error: null }))
    readHostedReviewReviewerCandidates(args.repo, args.target).then(
      (data) => mine === seq.current && setChoices({ data, loading: false, error: null }),
      (error: unknown) =>
        mine === seq.current &&
        setChoices({
          data: null,
          loading: false,
          error: error instanceof Error && error.message ? error.message : loadFailed
        })
    )
  }
  return {
    shown,
    busy: editState.sending.length > 0,
    // The picker keys rows by lowercased login or org/slug: the reviewer key without its kind.
    sendingLogins: new Set(editState.sending.map((key) => key.slice(key.indexOf(':') + 1))),
    toggle: (reviewer: HostedReviewReviewer) => edits.toggle(reviewer, shown),
    choices,
    loadChoices
  }
}
