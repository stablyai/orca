import { useState } from 'react'
import {
  getPRCommentGroupId,
  isResolvedPRCommentGroup,
  type PRCommentGroup
} from '../../../../../../src/shared/source-control/review-comments/pr-comment-groups'

/** A comment hidden on GitHub while shown stays in place, since moving its row would drop an open edit. */
export function useIsFoldedComment(
  groups: readonly PRCommentGroup[]
): (group: PRCommentGroup) => boolean {
  const [shownOpen, setShownOpen] = useState<ReadonlySet<string>>(() => new Set())
  const newlyShown = groups
    .filter((group) => group.kind === 'standalone' && !isResolvedPRCommentGroup(group))
    .map(getPRCommentGroupId)
    .filter((id) => !shownOpen.has(id))
  if (newlyShown.length > 0) {
    setShownOpen(new Set([...shownOpen, ...newlyShown]))
  }
  return (group) => isResolvedPRCommentGroup(group) && !shownOpen.has(getPRCommentGroupId(group))
}
