import { useEffect, useId } from 'react'
import { getEnvironmentRuntimeIdentityKey } from '@/runtime/hosts/observations/provider-runtime-context'
import { useGitHubWorkItemTarget } from '@/lib/work-items/github/github-work-item-target-context'
import {
  useHasUnsentReviewText,
  useUnsentReviewText
} from '@/lib/source-control/review/comments/use-unsent-review-text'
import { githubWorkItemTargetKey } from '../../../../shared/github/work-items/work-item-target'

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

/** Whether a reply waits in memory, so its box shows again when the user comes back. */
export function useHasUnsentGitHubReply(commentId: number): boolean {
  const itemKey = useGitHubItemKey()
  const instanceId = useId()
  return useHasUnsentReviewText(`${itemKey ?? instanceId}\0reply:${commentId}`)
}

/** One text box of the open issue or pull request; its unsent text outlives the page. */
export function useUnsentGitHubText(
  box: 'review' | 'approval' | 'comment' | 'description' | `reply:${number}`
) {
  const instanceId = useId()
  const itemKey = useGitHubItemKey()
  const text = useUnsentReviewText(`${itemKey ?? instanceId}\0${box}`)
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
