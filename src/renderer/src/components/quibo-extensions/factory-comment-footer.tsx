import type { DiffComment } from '../../../../shared/file-review/diff-comment-types'
import { DiffCommentAgentStatus } from '../diff-comments/DiffCommentAgentStatus'

/** The factory agent's reply and fix, under a diff comment that was sent to one. */
export function factoryCommentFooter(
  comment: DiffComment,
  worktreeId: string,
  onContentResize: () => void
): React.JSX.Element | null {
  return comment.factory && worktreeId ? (
    <DiffCommentAgentStatus
      factory={comment.factory}
      filePath={comment.filePath}
      worktreeId={worktreeId}
      onContentResize={onContentResize}
    />
  ) : null
}
