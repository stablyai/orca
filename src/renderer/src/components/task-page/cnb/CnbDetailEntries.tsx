import { Button } from '@/components/ui/button'
import CommentMarkdown from '@/components/comment-markdown/CommentMarkdown'
import { Pencil } from 'lucide-react'
import { CnbCommitChecks } from './CnbCommitChecks'
import { useCnbLabels } from './cnb-task-labels'
import type {
  CnbAction,
  CnbSection,
  CnbTaskResult
} from '../../../../../shared/work-items/cnb-native-tasks'
export type CnbEntry = NonNullable<CnbTaskResult['entries']>[number]
export function CnbDetailEntries({
  section,
  data,
  page,
  onPage,
  onReview,
  onAction,
  canComment,
  open
}: {
  section: CnbSection
  data: CnbTaskResult
  page: number
  onPage: (page: number) => void
  onReview: (id: string) => void
  onAction: (action: CnbAction, entry: CnbEntry) => void
  canComment: boolean
  open: boolean
}) {
  const label = useCnbLabels()
  if (section === 'checks') {
    return <CnbCommitChecks data={data} />
  }
  return (
    <>
      <div className="divide-y divide-border/50">
        {data.entries?.length ? (
          data.entries.map((entry) => (
            <article
              key={entry.id ?? entry.path ?? `${entry.title}:${entry.body}`}
              className="min-w-0 py-3"
            >
              <div className="flex items-center justify-between gap-2">
                <h3 className="min-w-0 break-words text-sm font-medium">{entry.title}</h3>
                {section === 'comments' && entry.id && (
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={label('editComment')}
                    title={label('editComment')}
                    disabled={!canComment}
                    onClick={() => onAction('editComment', entry)}
                  >
                    <Pencil />
                  </Button>
                )}
              </div>
              {section === 'comments' || section === 'reviews' || section === 'reviewComments' ? (
                <CommentMarkdown content={entry.body} />
              ) : (
                <pre className="mt-1 whitespace-pre-wrap break-all text-xs text-muted-foreground">
                  {entry.body}
                </pre>
              )}
              {section === 'reviews' && entry.id && (
                <Button variant="ghost" size="xs" onClick={() => onReview(entry.id!)}>
                  {label('reviewComments')}
                </Button>
              )}
              {section === 'files' && entry.path && open && (
                <Button
                  variant="ghost"
                  size="xs"
                  disabled={!canComment}
                  onClick={() => onAction('lineReview', entry)}
                >
                  {label('lineReview')}
                </Button>
              )}
            </article>
          ))
        ) : (
          <p className="py-4 text-sm text-muted-foreground">
            {label(
              section === 'builds' ? 'emptyBuilds' : section === 'comments' ? 'noActivity' : 'empty'
            )}
          </p>
        )}
      </div>
      {(page > 1 || data.more) && (
        <div className="flex items-center gap-2 text-sm">
          <Button size="sm" variant="ghost" disabled={page === 1} onClick={() => onPage(page - 1)}>
            {label('previous')}
          </Button>
          {page}
          <Button size="sm" variant="ghost" disabled={!data.more} onClick={() => onPage(page + 1)}>
            {label('next')}
          </Button>
        </div>
      )}
    </>
  )
}
