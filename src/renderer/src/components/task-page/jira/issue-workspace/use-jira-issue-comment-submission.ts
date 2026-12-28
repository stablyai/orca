import { useCallback } from 'react'
import { toast } from 'sonner'
import type { Dispatch, RefObject, SetStateAction } from 'react'
import type { JiraComment, JiraIssue } from '../../../../../../shared/jira/jira-types'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../../shared/identifiers/non-secure-context-uuid'
import type { useUnsentReviewText } from '@/lib/source-control/review/comments/use-unsent-review-text'
import { getCommentBodySubmitState } from '@/lib/source-control/review/comments/comment-body-submit-state'
import { translate } from '@/i18n/i18n'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { jiraAddIssueCommentForTarget } from '@/runtime/jira/runtime-jira-detail-client'

type JiraIssueCommentSubmissionArgs = {
  displayed: JiraIssue | null
  loadedRequestKeyRef: RefObject<string | null | undefined>
  optimisticCommentsRef: RefObject<JiraComment[]>
  owner: RuntimeClientTarget
  setComments: Dispatch<SetStateAction<JiraComment[]>>
  unsentComment: ReturnType<typeof useUnsentReviewText>
}

export function useJiraIssueCommentSubmission({
  displayed,
  loadedRequestKeyRef,
  optimisticCommentsRef,
  owner,
  setComments,
  unsentComment: { body, send }
}: JiraIssueCommentSubmissionArgs): () => Promise<void> {
  return useCallback(async (): Promise<void> => {
    if (!displayed) {
      return
    }
    const bodyState = getCommentBodySubmitState(body)
    if (bodyState.status !== 'ready') {
      return
    }
    const requestKey = loadedRequestKeyRef.current
    await send(async () => {
      const result = await jiraAddIssueCommentForTarget(
        owner,
        displayed.key,
        bodyState.body,
        displayed.siteId
      )
      if (!result.ok) {
        throw new Error(result.error)
      }
      if (requestKey !== loadedRequestKeyRef.current) {
        return true
      }
      const comment: JiraComment = {
        id: result.id || createBrowserUuid(),
        body: bodyState.body,
        createdAt: new Date().toISOString(),
        user: {
          accountId: 'local',
          displayName: translate('auto.components.issueComments.you', 'You')
        }
      }
      optimisticCommentsRef.current.push(comment)
      setComments((previous) =>
        previous.some(({ id }) => id === comment.id) ? previous : [...previous, comment]
      )
      return true
    }).catch((error: unknown) => {
      toast.error(
        readIpcErrorDetail(error) ??
          translate('auto.components.JiraIssueWorkspace.fa132c8aed', 'Failed to add comment.')
      )
    })
  }, [body, displayed, loadedRequestKeyRef, optimisticCommentsRef, owner, send, setComments])
}
