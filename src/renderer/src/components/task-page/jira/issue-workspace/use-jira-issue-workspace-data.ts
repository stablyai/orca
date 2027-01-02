import { useCallback, useEffect, useRef, useState } from 'react'
import { readIpcErrorDetailOrName } from '@/runtime/errors/ipc-error'
import { parseJiraStatusError } from '#shared/jira/jira-status-error'
import { useUnsentReviewText } from '@/lib/source-control/review/comments/use-unsent-review-text'
import type { JiraComment, JiraIssue, JiraPriority } from '#shared/jira/jira-types'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import {
  jiraGetIssueForTarget,
  jiraListPrioritiesForTarget
} from '@/runtime/jira/runtime-jira-detail-client'
import {
  mergeJiraIssueHydration,
  type EditableJiraIssueField
} from './jira-issue-workspace-hydration'
import { useJiraIssueRemoteDetails } from './use-jira-issue-remote-details'

type JiraIssueWorkspaceDataArgs = {
  issue: JiraIssue | null
  owner: RuntimeClientTarget
  requestKey: string | null
}

export function useJiraIssueWorkspaceData({
  issue,
  owner,
  requestKey
}: JiraIssueWorkspaceDataArgs) {
  const [fullIssue, setFullIssue] = useState<JiraIssue | null>(null)
  const [issueLoading, setIssueLoading] = useState(false)
  const [issueError, setIssueError] = useState<string | null>(null)
  const [issueRetry, setIssueRetry] = useState<{ commentsError: string | null } | null>(null)
  const [priorities, setPriorities] = useState<JiraPriority[]>([])
  const [pendingFields, setPendingFields] = useState<ReadonlySet<string>>(new Set())
  const [labelsDraft, setLabelsDraft] = useState('')
  // The labels as last filled in, so a label a teammate adds later never counts as removed here.
  const [labelsSource, setLabelsSource] = useState('')
  const unsentComment = useUnsentReviewText(`jira\0${requestKey}\0comment`)
  const requestIdRef = useRef(0)
  const optimisticCommentsRef = useRef<JiraComment[]>([])
  const editedFieldsRef = useRef(new Set<EditableJiraIssueField>())
  const remoteDetails = useJiraIssueRemoteDetails(owner, requestIdRef, optimisticCommentsRef)
  const {
    loadComments,
    loadTransitions,
    setComments,
    setCommentsError,
    setCommentsLoading,
    setTransitions,
    setTransitionsError,
    setTransitionsLoading
  } = remoteDetails
  const loadIssue = useCallback(
    async (targetIssue: JiraIssue, requestId: number): Promise<void> => {
      try {
        const result = await jiraGetIssueForTarget(owner, targetIssue.key, targetIssue.siteId, true)
        if (requestId !== requestIdRef.current) {
          return
        }
        setIssueError(null)
        if (!result) {
          return
        }
        const edited = new Set(editedFieldsRef.current)
        setFullIssue((current) => mergeJiraIssueHydration(result, current, edited))
        if (!edited.has('labels')) {
          setLabelsDraft((draft) =>
            draft === targetIssue.labels.join(', ') ? result.labels.join(', ') : draft
          )
        }
      } catch (error) {
        if (requestId === requestIdRef.current) {
          setIssueError(readIpcErrorDetailOrName(error))
        }
      }
    },
    [owner]
  )
  const displayed = fullIssue ?? issue
  // While a retry reads the comments again, they still count as failed.
  const commentsError =
    remoteDetails.commentsError ??
    (remoteDetails.commentsLoading ? (issueRetry?.commentsError ?? null) : null)
  const retryIssue = async (targetIssue: JiraIssue): Promise<void> => {
    const requestId = requestIdRef.current
    setIssueRetry({ commentsError })
    await Promise.all([
      loadIssue(targetIssue, requestId),
      commentsError !== null ? loadComments(targetIssue, requestId) : undefined
    ])
    if (requestId === requestIdRef.current) {
      setIssueRetry(null)
    }
  }
  const loadFailure =
    issueError !== null && displayed && !displayed.description?.trim()
      ? {
          reasons: [
            ...new Set(
              [issueError, ...(commentsError === null ? [] : [commentsError])].map(
                (message) => parseJiraStatusError(message)?.details || message
              )
            )
          ],
          withComments: commentsError !== null,
          retrying: issueRetry !== null,
          retry: () => void retryIssue(displayed)
        }
      : null
  // Null means closed. An invalidated effect must resync even if it resumes closed.
  const loadedRequestKeyRef = useRef<string | null | undefined>(null)

  // oxlint-disable-next-line react-doctor/no-derived-state-effect -- Why: seeds editable issue drafts while IPC hydration runs and invalidates obsolete requests.
  useEffect(() => {
    if (loadedRequestKeyRef.current === requestKey) {
      return
    }
    loadedRequestKeyRef.current = requestKey
    requestIdRef.current += 1
    // oxlint-disable-next-line react-doctor/no-adjust-state-on-prop-change -- Another issue opened, so all state of the last one goes.
    setPendingFields(new Set())
    // oxlint-disable-next-line react-doctor/no-adjust-state-on-prop-change -- As above.
    setIssueError(null)
    // oxlint-disable-next-line react-doctor/no-adjust-state-on-prop-change -- As above.
    setIssueRetry(null)
    if (!issue) {
      setFullIssue(null)
      setIssueLoading(false)
      setComments([])
      setCommentsLoading(false)
      setCommentsError(null)
      setTransitions([])
      setTransitionsError(null)
      setTransitionsLoading(false)
      setPriorities([])
      optimisticCommentsRef.current = []
      return
    }

    const requestId = requestIdRef.current
    optimisticCommentsRef.current = []
    editedFieldsRef.current = new Set()
    setFullIssue(issue)
    setLabelsDraft(issue.labels.join(', '))
    setComments([])
    setCommentsError(null)
    setTransitions([])
    setTransitionsError(null)
    setIssueLoading(true)

    void loadIssue(issue, requestId).finally(() => {
      if (requestId === requestIdRef.current) {
        setIssueLoading(false)
      }
    })

    void jiraListPrioritiesForTarget(owner, issue.siteId)
      .then((nextPriorities) => {
        if (requestId === requestIdRef.current) {
          setPriorities(nextPriorities)
        }
      })
      .catch(() => {})

    void loadTransitions(issue, requestId)
    void loadComments(issue, requestId)
  }, [
    issue,
    loadComments,
    loadIssue,
    loadTransitions,
    owner,
    requestKey,
    setComments,
    setCommentsError,
    setCommentsLoading,
    setTransitions,
    setTransitionsError,
    setTransitionsLoading
  ])

  useEffect(
    () => () => {
      requestIdRef.current += 1
      loadedRequestKeyRef.current = undefined
    },
    []
  )

  return {
    ...remoteDetails,
    editedFieldsRef,
    fullIssue,
    issueLoading,
    labelsDraft,
    labelsSource,
    loadFailure,
    loadedRequestKeyRef,
    optimisticCommentsRef,
    pendingFields,
    priorities,
    requestIdRef,
    setFullIssue,
    setLabelsDraft,
    setLabelsSource,
    setPendingFields,
    setPriorities,
    unsentComment
  }
}
