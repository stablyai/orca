import type { DiffComment } from '../../../../../../shared/file-review/diff-comment-types'
import { getDiffCommentSource } from '../../../../../../shared/file-review/diff-comment-source'

export { getDiffCommentSource }

export function isDiffComment(comment: Pick<DiffComment, 'source'>): boolean {
  return !comment.source || comment.source === 'diff'
}

export function isMarkdownComment<T extends Pick<DiffComment, 'source' | 'filePath'>>(
  comment: T
): comment is T & { source: 'markdown' } {
  return getDiffCommentSource(comment) === 'markdown'
}

export function getDiffCommentLineLabel(
  comment: Pick<DiffComment, 'lineNumber' | 'startLine'>,
  compact = false
): string {
  if (comment.startLine !== undefined && comment.startLine !== comment.lineNumber) {
    return compact
      ? `L${comment.startLine}-L${comment.lineNumber}`
      : `Lines ${comment.startLine}-${comment.lineNumber}`
  }
  return compact ? `L${comment.lineNumber}` : `Line ${comment.lineNumber}`
}
