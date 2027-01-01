import { useAppStore } from '@/store'
import { getLinearSourceScope } from '@/store/slices/linear/linear-slice-scope'
import { observeLinearIssueRead } from '@/store/slices/linear/linear-issue-read-lifecycle'
import { useLinearIssuePublication } from '@/lib/work-items/linear/useLinearIssuePublication'
import { translate } from '@/i18n/i18n'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { taskProviderErrorText } from '@/lib/work-items/task-provider-error-copy'
import { taskSourceEnvironmentId } from '@/lib/work-items/task-source-runtime-target'
import { useCallback, useEffect, useRef, useState } from 'react'

import { createNonSecureContextUuid as createBrowserUuid } from '#shared/identifiers/non-secure-context-uuid'
import { useMountedRef } from '@/hooks/useMountedRef'
import { linearIssueComments } from '@/runtime/linear/runtime-linear-issue-client'
import type { RowLessSource as RuntimeLinearSettings } from '@/runtime/hosts/selection/default-creation-host'
import { initLinearIssueEditState } from '@/components/task-page/linear/item-drawer/linear-item-drawer-types'
import type {
  LinearEditState,
  LinearLocalComment
} from '@/components/task-page/linear/item-drawer/linear-item-drawer-types'
import type { LinearComment, LinearIssue } from '#shared/linear/issue-types'
import { closeSignedOutLinearIssue } from './close-signed-out-linear-issue'
import { hasRefusedLinearIssueText, linearIssueTextDraftKey } from './linear-issue-text-draft-state'

function mergeLinearIssueComments(
  fetched: LinearComment[],
  optimistic: LinearComment[]
): LinearComment[] {
  if (optimistic.length === 0) {
    return fetched
  }
  const fetchedIds = new Set(fetched.map((comment) => comment.id))
  return [...fetched, ...optimistic.filter((comment) => !fetchedIds.has(comment.id))]
}

type LinearIssueWorkspaceDetailState = {
  displayed: LinearIssue
  issueLoading: boolean
  comments: LinearComment[]
  commentsLoading: boolean
  commentsError: string | null
  editState: LinearEditState
  handleCommentAdded: (comment: LinearLocalComment) => void
  retryComments: () => Promise<void>
}

export function useLinearIssueWorkspaceDetail({
  issue,
  providerSettings,
  defaultEnvironmentId,
  requestKey
}: {
  issue: LinearIssue
  providerSettings: RuntimeLinearSettings
  defaultEnvironmentId: string | null | undefined
  requestKey: string
}): LinearIssueWorkspaceDetailState {
  const publication = useLinearIssuePublication(issue, providerSettings)
  const { isCurrent } = publication
  const fullIssue = publication.issue ?? issue
  const issueLoading = publication.loading
  const [comments, setComments] = useState<LinearComment[]>([])
  const [commentsLoading, setCommentsLoading] = useState(true)
  const [commentsError, setCommentsError] = useState<string | null>(null)
  const editState = initLinearIssueEditState(fullIssue)
  const optimisticCommentsRef = useRef<LinearComment[]>([])
  const commentsRequestIdRef = useRef(0)
  const hydrationRequestIdRef = useRef(0)
  const mountedRef = useMountedRef()
  // The store knows the sign-in of the default host only, so another host is asked. Not while refused
  // text is back on screen: the editor shows it once, and closing the issue would lose it.
  const [asksOwnHost] = useState(
    () =>
      providerSettings.kind === 'task-source' &&
      taskSourceEnvironmentId(providerSettings) !== (defaultEnvironmentId?.trim() || null) &&
      !hasRefusedLinearIssueText(linearIssueTextDraftKey(providerSettings, issue.id))
  )

  const handleCommentAdded = useCallback((comment: LinearLocalComment) => {
    const added: LinearComment = {
      id: comment.id || createBrowserUuid(),
      body: comment.body,
      createdAt: comment.createdAt,
      user: { displayName: translate('auto.components.issueComments.you', 'You') }
    }
    optimisticCommentsRef.current.push(added)
    setComments((current) => [...current, added])
  }, [])

  const loadComments = useCallback(
    (targetIssue: LinearIssue, targetProviderSettings: RuntimeLinearSettings): Promise<void> => {
      const requestId = ++commentsRequestIdRef.current
      const current = () =>
        mountedRef.current && requestId === commentsRequestIdRef.current && isCurrent()
      // react-doctor-disable-next-line react-doctor/no-impure-state-updater -- Read-only lifetime predicate must run at consumption; it mutates no state or token.
      setCommentsLoading((previous) => (current() ? true : previous))
      // react-doctor-disable-next-line react-doctor/no-impure-state-updater -- Read-only lifetime predicate must run at consumption; it mutates no state or token.
      setCommentsError((previous) => (current() ? null : previous))
      return linearIssueComments(targetProviderSettings, targetIssue.id, targetIssue.workspaceId)
        .then((fetched) => {
          if (current()) {
            setComments((previous) =>
              // react-doctor-disable-next-line react-doctor/no-impure-state-updater -- Read-only lifetime predicate must run at consumption; it mutates no state or token.
              current()
                ? mergeLinearIssueComments(fetched, optimisticCommentsRef.current)
                : previous
            )
          }
        })
        .catch((error) => {
          if (current()) {
            setCommentsError((previous) =>
              // react-doctor-disable-next-line react-doctor/no-impure-state-updater -- Read-only lifetime predicate must run at consumption; it mutates no state or token.
              current()
                ? taskProviderErrorText(readIpcErrorDetail(error)) ||
                  translate('taskProviders.linear.commentsLoadFailed', 'Failed to load comments.')
                : previous
            )
          }
        })
        .finally(() => {
          if (current()) {
            // react-doctor-disable-next-line react-doctor/no-impure-state-updater -- Read-only lifetime predicate must run at consumption; it mutates no state or token.
            setCommentsLoading((previous) => (current() ? false : previous))
          }
        })
    },
    [mountedRef, isCurrent]
  )

  const retryComments = useCallback(
    () => loadComments(issue, providerSettings),
    [issue, loadComments, providerSettings]
  )

  useEffect(() => {
    const requestId = ++hydrationRequestIdRef.current
    const scope = getLinearSourceScope(providerSettings)
    const current = () =>
      mountedRef.current && requestId === hydrationRequestIdRef.current && isCurrent()
    const initialRequest = { issue, providerSettings }
    let initial = true
    let opening = asksOwnHost
    let views = 0
    const release = observeLinearIssueRead(
      useAppStore
        .getState()
        .fetchLinearIssue(initialRequest.issue.id, initialRequest.issue.workspaceId, {
          scope,
          force: true,
          seed: initialRequest.issue
        }),
      current,
      (lease, view) => {
        const seed = initial && view.kind === 'loading'
        initial = false
        publication.read(lease, view, seed)
        const turn = ++views
        // Only the opening read asks: an edit refused later leaves its text on screen.
        if (opening && view.kind === 'data' && !view.data) {
          void closeSignedOutLinearIssue(
            scope,
            initialRequest.issue.id,
            () => turn === views && current()
          )
        }
        opening &&= view.kind === 'loading'
      }
    )
    void loadComments(initialRequest.issue, initialRequest.providerSettings)
    return () => {
      release()
      hydrationRequestIdRef.current += 1
      commentsRequestIdRef.current += 1
    }
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- Why: requestKey captures source/runtime/issue identity; field updates must not restart hydration.
  }, [publication.read, isCurrent, loadComments, mountedRef, requestKey])

  return {
    displayed: fullIssue,
    issueLoading,
    comments,
    commentsLoading,
    commentsError,
    editState,
    handleCommentAdded,
    retryComments
  }
}
