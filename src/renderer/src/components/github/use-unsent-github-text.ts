import { useEffect, useId, useRef } from 'react'
import { getEnvironmentRuntimeIdentityKey } from '@/runtime/hosts/observations/provider-runtime-context'
import { useGitHubWorkItemTarget } from '@/lib/work-items/github/github-work-item-target-context'
import {
  discardUnsentReviewText,
  hasUnsentReviewText,
  savedReviewTextKey,
  useHasUnsentReviewText,
  useUnsentReviewText
} from '@/lib/source-control/review/comments/use-unsent-review-text'
import { githubWorkItemTargetKey } from '#shared/github/work-items/work-item-target'

function useGitHubItemKey(): string | null {
  const item = useGitHubWorkItemTarget()
  return item
    ? [
        getEnvironmentRuntimeIdentityKey(
          item.target.kind === 'environment' ? item.target.environmentId : null
        ),
        githubWorkItemTargetKey(item.resource)
      ].join('\0')
    : null
}

/** A comment's reply box: open while the user replies, or while its unsent text waits. */
export function useGitHubReplyBox(
  commentId: number,
  replying: boolean,
  onToggleReply: (commentId: number) => void
) {
  const itemKey = useGitHubItemKey()
  const instanceId = useId()
  const box = `reply:${commentId}`
  const key = itemKey ? savedReviewTextKey(itemKey, box) : `${instanceId}\0${box}`
  const hasEntry = useHasUnsentReviewText(key)
  const open = replying || hasEntry
  const focusRef = useRef<(() => void) | null>(null)

  const pressReply = (): void => {
    const hasText = hasUnsentReviewText(key)
    if (hasText) {
      focusRef.current?.()
    } else {
      discardUnsentReviewText(key)
    }
    // Only an open box without text closes.
    if (replying !== (hasText || !open)) {
      onToggleReply(commentId)
    }
  }
  return { open, focusRef, pressReply }
}

/** One text box of the open issue or pull request, or of `reviewKey` outside their pages. */
export function useUnsentGitHubText(
  box: 'review' | 'approval' | 'comment' | 'description' | `reply:${number}`,
  reviewKey?: string
) {
  const instanceId = useId()
  const pageItemKey = useGitHubItemKey()
  const itemKey = reviewKey ?? pageItemKey
  const text = useUnsentReviewText(
    itemKey ? savedReviewTextKey(itemKey, box) : `${instanceId}\0${box}`
  )
  const { discard } = text

  useEffect(
    () => () => {
      if (itemKey === null) {
        discard()
      }
    },
    [discard, itemKey]
  )
  return text
}
