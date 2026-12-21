import { ArrowLeft, ArrowRight, ExternalLink, LoaderCircle } from 'lucide-react'
import type { NotionGetTaskResult, NotionTask } from '../../../../../shared/notion/notion-tasks'
import { NotionTaskStatus, notionTaskMetaLine } from './NotionTaskMeta'
import { NotionTaskStatusSelect } from './NotionTaskStatusSelect'
import { NotionTaskCommentBox } from './NotionTaskCommentBox'
import CommentMarkdown from '@/components/comment-markdown/CommentMarkdown'
import { Button } from '@/components/ui/button'
import { RailPageScroll } from '@/components/rail-page/RailPage'
import { useTranslate } from '@/i18n/use-translate'

export function NotionTaskDetail({
  result,
  onBack,
  onReload,
  onOpenExternal,
  onStartWorkspace,
  statusPending = false,
  onStatusChange,
  onComment
}: {
  result: NotionGetTaskResult | null
  onBack: () => void
  onReload: () => void
  onOpenExternal: (url: string) => void
  onStartWorkspace: (task: NotionTask) => void
  statusPending?: boolean
  onStatusChange: (optionId: string) => void
  onComment: (body: string) => Promise<boolean>
}): React.JSX.Element {
  const t = useTranslate()
  const task = result?.ok ? result.task : null
  return (
    <div className="flex min-h-0 max-h-full flex-col overflow-hidden bg-background">
      <div className="flex min-h-10 flex-none items-center justify-between gap-3 border-b border-border/50 bg-muted/35 px-(--rail-page-gutter) py-1">
        <Button variant="ghost" size="sm" onClick={onBack}>
          <ArrowLeft />
          {t('auto.components.TaskPage.notionBack', 'Notion list')}
        </Button>
        {task?.url ? (
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" onClick={() => onOpenExternal(task.url)}>
              <ExternalLink />
              {t('auto.components.TaskPage.notionOpen', 'Open in Notion')}
            </Button>
            <Button size="sm" onClick={() => onStartWorkspace(task)}>
              {t('auto.components.TaskPage.notionStartWorkspace', 'Start workspace')}
              <ArrowRight />
            </Button>
          </div>
        ) : null}
      </div>
      <RailPageScroll className="min-h-0 flex-1 overflow-auto scrollbar-sleek">
        {!result ? (
          <div className="flex items-center justify-center py-14" aria-busy="true">
            <LoaderCircle className="size-5 animate-spin text-muted-foreground" />
          </div>
        ) : !result.ok ? (
          <div role="alert" className="flex flex-col items-center gap-3 px-4 py-10 text-center">
            <p className="text-sm text-destructive">{result.error}</p>
            <Button variant="outline" size="sm" onClick={onReload}>
              {t('auto.components.TaskPage.notionRetry', 'Retry')}
            </Button>
          </div>
        ) : (
          <article className="px-(--rail-page-gutter) py-4">
            <h2 className="text-lg font-semibold text-foreground">{result.task.title}</h2>
            <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              {result.statusControl?.options.length ? (
                <NotionTaskStatusSelect
                  control={result.statusControl}
                  pending={statusPending}
                  onChange={onStatusChange}
                />
              ) : (
                <NotionTaskStatus task={result.task} />
              )}
              <span>{notionTaskMetaLine(result.task)}</span>
            </div>
            <div className="mt-4">
              {result.markdown.trim() ? (
                <CommentMarkdown content={result.markdown} variant="document" expandImages />
              ) : (
                <p className="text-sm text-muted-foreground">
                  {t('auto.components.TaskPage.notionNoContent', 'This page has no content.')}
                </p>
              )}
            </div>
            {result.truncated ? (
              <p className="mt-4 text-xs text-muted-foreground">
                {t(
                  'auto.components.TaskPage.notionTruncated',
                  'This page is long. Open it in Notion to read the rest.'
                )}
              </p>
            ) : null}
          </article>
        )}
      </RailPageScroll>
      {result?.ok && result.readOnly ? (
        <p className="flex-none border-t border-border/50 px-(--rail-page-gutter) py-2 text-xs text-muted-foreground">
          {t(
            'auto.components.TaskPage.notionReadOnly',
            'Read-only: status changes and comments are off for this database.'
          )}
        </p>
      ) : result?.ok ? (
        <NotionTaskCommentBox onSubmit={onComment} />
      ) : null}
    </div>
  )
}
