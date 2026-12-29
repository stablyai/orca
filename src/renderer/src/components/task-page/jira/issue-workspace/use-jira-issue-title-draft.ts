import { useCallback, useState } from 'react'
import { useUnsentReviewText } from '@/lib/source-control/review/comments/use-unsent-review-text'

/** The title field of the open issue; a typed title that was not saved outlives the preview. */
export function useJiraIssueTitleDraft(requestKey: string | null, storedTitle: string | undefined) {
  const { body, original, edited, sending, setEditedBody, send, discard } = useUnsentReviewText(
    `jira\0${requestKey}\0title`
  )
  const [typedRequestKey, setTypedRequestKey] = useState<string | null>(null)
  if (typedRequestKey !== null && typedRequestKey !== requestKey) {
    setTypedRequestKey(null)
  }
  // A title typed on an earlier visit must not come back and hide a newer one from Jira.
  const current = edited && (typedRequestKey === requestKey || original === storedTitle)

  const setTitleDraft = useCallback(
    (title: string): void => {
      if (storedTitle === undefined) {
        return
      }
      setTypedRequestKey(requestKey)
      if (sending) {
        // The stored title is optimistic until Jira answers.
        setEditedBody(title, original ?? storedTitle)
      } else if (title === storedTitle) {
        discard()
      } else {
        setEditedBody(title, storedTitle)
      }
    },
    [discard, original, requestKey, sending, setEditedBody, storedTitle]
  )

  return {
    titleDraft: current ? body : (storedTitle ?? ''),
    setTitleDraft,
    titleSaving: sending,
    sendTitle: send
  }
}
