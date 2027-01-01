import { useCallback, useState } from 'react'
import { useGitHubImagePending } from '@/components/github/use-github-image-uploads'
import { commentBodyKeepingBlockIndent } from '@/lib/source-control/review/comments/pr-comment-conversation-reply-body'
import { useUnsentReviewText } from '@/lib/source-control/review/comments/use-unsent-review-text'
import type { PRComment } from '#shared/github/comments/comment-types'

export type CommentEdit = ReturnType<typeof useCommentEdit>

/** One comment's edit: open while started here or while unsent text from an earlier visit remains. */
export function useCommentEdit({
  reviewKey,
  comment,
  onEditComment
}: {
  reviewKey: string
  comment: PRComment
  onEditComment?: (comment: PRComment, body: string) => Promise<boolean>
}) {
  const images = useGitHubImagePending()
  const [startedHere, setStartedHere] = useState(false)
  const {
    body: unsentBody,
    edited,
    setBody: setDraft,
    sending,
    send,
    discard
  } = useUnsentReviewText(`${reviewKey}::edit:${comment.id}`)
  const draft = edited ? unsentBody : comment.body

  const start = useCallback((): void => setStartedHere(true), [])

  const cancel = useCallback((): void => {
    setStartedHere(false)
    discard()
  }, [discard])

  const save = useCallback(async (): Promise<void> => {
    if (images.pendingRef.current) {
      return
    }
    const bodyToSend = commentBodyKeepingBlockIndent(draft)
    if (!onEditComment || !changesComment(comment, bodyToSend)) {
      cancel()
      return
    }
    // An untouched draft can differ by its trimmed whitespace; keep it shown while it saves.
    setDraft(draft)
    if (await send(() => onEditComment(comment, bodyToSend))) {
      setStartedHere(false)
    }
  }, [cancel, comment, draft, images.pendingRef, onEditComment, send, setDraft])

  const bodyToSend = commentBodyKeepingBlockIndent(draft)
  return {
    editing: startedHere || edited,
    startedHere,
    draft,
    setDraft,
    sending,
    canSave: !images.pending && !sending && changesComment(comment, bodyToSend),
    onImagesPending: images.onPending,
    start,
    cancel,
    save
  }
}

function changesComment(comment: PRComment, body: string): boolean {
  return body.length > 0 && body !== commentBodyKeepingBlockIndent(comment.body)
}
