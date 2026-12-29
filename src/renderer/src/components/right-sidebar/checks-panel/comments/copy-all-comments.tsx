import type { PRComment } from '#shared/github/comments/comment-types'
import { useTranslate } from '@/i18n/use-translate'
import { CopyButton, formatLineRange } from './comment-controls'

export function CopyAllButton({
  text,
  disabled
}: {
  text: string
  disabled: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const copyAllLabel = t(
    'auto.components.right.sidebar.checks.panel.content.097012c048',
    'Copy all'
  )
  const copiedLabel = t('auto.components.right.sidebar.checks.panel.content.1e53e45072', 'Copied')
  return (
    <CopyButton
      text={text}
      title={copyAllLabel}
      ariaLabel={copyAllLabel}
      copiedLabel={copiedLabel}
      disabled={disabled}
      className="text-muted-foreground"
    />
  )
}

/** Build paste-ready context while preserving the current comment filter. */
export function buildCopyAllCommentsText(comments: PRComment[]): string {
  return comments
    .map((comment) => {
      const lineRange = formatLineRange(comment)
      const location = comment.path
        ? lineRange
          ? `${comment.path}:${lineRange}`
          : comment.path
        : 'PR conversation'
      const source = comment.url ? `Source: ${comment.url}` : null
      return [`Author: ${comment.author}`, `Context: ${location}`, source, '', comment.body]
        .filter((line): line is string => line !== null)
        .join('\n')
    })
    .join('\n\n---\n\n')
}
