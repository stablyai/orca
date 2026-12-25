import type { EditorTabViewStateOwner } from '../../model-lifetime/retention/editor-view-state-cache'
import { useDropHeldMarkdownAnchor } from './useDropHeldMarkdownAnchor'
import { usePendingMarkdownAnchor } from './usePendingMarkdownAnchor'

/** While a view stands in for an unread file, a click or key drops a chat link's heading; editor links keep theirs. */
export function useDropChatLinkAnchor(
  viewStateOwner: EditorTabViewStateOwner | undefined,
  worktreeId: string | undefined
): void {
  const armedAnchor = usePendingMarkdownAnchor(
    viewStateOwner?.fileId ?? '',
    viewStateOwner?.tabId ?? '',
    worktreeId ?? ''
  )
  useDropHeldMarkdownAnchor(armedAnchor?.fromChat ? armedAnchor : null)
}
