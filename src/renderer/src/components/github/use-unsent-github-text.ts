import { useEffect, useId } from 'react'
import { getEnvironmentRuntimeIdentityKey } from '@/runtime/hosts/observations/provider-runtime-context'
import { useGitHubWorkItemTarget } from '@/components/github-item-dialog/load-item-details/github-work-item-target-context'
import { useUnsentReviewText } from '@/lib/source-control/review/comments/use-unsent-review-text'
import { githubWorkItemTargetKey } from '../../../../shared/github/work-items/work-item-target'

/** One text box of the open issue or pull request; its unsent text outlives the page. */
export function useUnsentGitHubText(
  box: 'review' | 'approval' | 'comment' | 'description' | `reply:${number}`
) {
  const item = useGitHubWorkItemTarget()
  const instanceId = useId()
  const itemKey = item
    ? [
        getEnvironmentRuntimeIdentityKey(
          item.target.kind === 'environment' ? item.target.environmentId : null
        ),
        githubWorkItemTargetKey(item.resource)
      ].join('\0')
    : null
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
