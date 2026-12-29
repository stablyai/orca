import CommentMarkdown from '@/components/comment-markdown/CommentMarkdown'
import type { PRCheckRunDetails } from '../../../../../../shared/github/checks/check-types'

export function CheckRunOutputSection({
  details: { title, summary, text }
}: {
  details: Pick<PRCheckRunDetails, 'title' | 'summary' | 'text'>
}): React.JSX.Element {
  return (
    <div className="min-w-0">
      {title && <div className="mb-1 text-xs font-medium text-foreground">{title}</div>}
      {summary && (
        <CommentMarkdown
          content={summary}
          variant="document"
          className="min-w-0 max-w-full overflow-hidden break-words text-xs leading-relaxed [&_a]:break-all [&_code]:break-words [&_pre]:max-w-full"
        />
      )}
      {text && (
        <CommentMarkdown
          content={text}
          variant="document"
          className="mt-2 min-w-0 max-w-full overflow-hidden break-words text-xs leading-relaxed [&_a]:break-all [&_code]:break-words [&_pre]:max-w-full"
        />
      )}
    </div>
  )
}
