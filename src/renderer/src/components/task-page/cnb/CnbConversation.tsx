import type { ReactNode } from 'react'
import { MessageSquare, GitMerge, Pencil } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { Button } from '@/components/ui/button'
import { DialogError } from '@/components/ui/dialog-parts'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import CommentMarkdown from '@/components/comment-markdown/CommentMarkdown'
import type { CnbAction, CnbTaskRow } from '#shared/work-items/cnb-native-tasks'
import { useCnbLabels } from '@/lib/work-items/cnb/cnb-task-labels'
export function CnbConversation({
  pr,
  metadata,
  display,
  row,
  error,
  refresh,
  disabled,
  showAction,
  entries
}: {
  pr: boolean
  metadata: ReactNode
  display: CnbTaskRow
  row?: CnbTaskRow
  error?: string
  refresh: () => void
  disabled: (action: CnbAction) => boolean
  showAction: (action: CnbAction) => void
  entries: ReactNode
}) {
  const label = useCnbLabels(),
    state = display.state,
    open = state === 'open'
  return (
    <div
      className={cn(
        'grid min-w-0 gap-5',
        pr && '@3xl/detail:grid-cols-[minmax(0,1fr)_minmax(12rem,18rem)]'
      )}
    >
      <div className="grid min-w-0 content-start gap-5">
        {!pr && metadata}
        <article className="min-w-0 rounded-lg border border-border/50 bg-card shadow-xs">
          <header className="flex min-h-9 items-center gap-2 border-b border-border/50 px-3 py-1 text-xs text-muted-foreground">
            <strong className="font-medium text-foreground">
              {display.author || label('body')}
            </strong>
            {display.updated?.slice(0, 10)}
            {state !== 'merged' && (
              <Button
                className="ml-auto"
                aria-label={label('edit')}
                variant="ghost"
                size="icon-xs"
                disabled={disabled('edit')}
                onClick={() => showAction('edit')}
              >
                <Pencil />
              </Button>
            )}
          </header>
          <div className="px-4 py-4">
            {row ? (
              <CommentMarkdown content={row.body || label('noBody')} variant="document" />
            ) : error ? (
              <DialogError onRetry={refresh}>{error}</DialogError>
            ) : (
              <LoadingSpinner />
            )}
          </div>
        </article>
        <section>
          <div className="flex items-center gap-2 border-b border-border/50 pb-2">
            <MessageSquare className="size-4 text-muted-foreground" />
            <h2 className="text-sm font-medium">{label('comments')}</h2>
          </div>
          {entries}
          <Button
            className="mt-1"
            variant="outline"
            size="xs"
            disabled={disabled('comment')}
            onClick={() => showAction('comment')}
          >
            {label('comment')}
          </Button>
        </section>
      </div>
      {pr && (
        <aside className="grid min-w-0 content-start gap-4">
          {open && (
            <Button
              size="sm"
              variant="merge"
              disabled={disabled('merge')}
              onClick={() => showAction('merge')}
            >
              <GitMerge />
              {label('merge')}
            </Button>
          )}
          {display.merge && (
            <p className="flex items-center gap-2 text-xs text-muted-foreground">
              <GitMerge aria-hidden="true" className="size-3.5" />
              {display.merge}
            </p>
          )}
          {metadata}
        </aside>
      )}
    </div>
  )
}
