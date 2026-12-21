import { ArrowRight, ExternalLink, Link2, LoaderCircle, Maximize2, X } from 'lucide-react'
import { useMemo, useState } from 'react'
import type { NormalizedStatusCategory, NormalizedTaskItem, TaskPreviewData } from './types'
import {
  extractRelatedLinks,
  formatCompactRelativeTime,
  priorityRank
} from './task-split-list-model'
import CommentMarkdown from '@/components/comment-markdown/CommentMarkdown'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'

export function statusDotClass(category: NormalizedStatusCategory | 'all'): string {
  switch (category) {
    case 'todo':
      return 'bg-muted-foreground/70'
    case 'in_progress':
      return 'bg-sky-400'
    case 'in_review':
      return 'bg-amber-400'
    case 'done':
      return 'bg-emerald-400'
    case 'cancelled':
      return 'bg-zinc-500'
    default:
      return 'bg-foreground/60'
  }
}

export function priorityBadgeClass(priority: string | null): string {
  const rank = priorityRank(priority)
  if (rank >= 4) {
    return 'border-red-500/40 bg-red-500/15 text-red-300'
  }
  if (rank === 3) {
    return 'border-rose-500/35 bg-rose-500/10 text-rose-300'
  }
  if (rank === 2) {
    return 'border-amber-500/35 bg-amber-500/10 text-amber-300'
  }
  if (rank === 1) {
    return 'border-border/60 bg-muted/40 text-muted-foreground'
  }
  return 'border-border/40 bg-transparent text-muted-foreground'
}

export function TaskPreviewPane({
  preview,
  sourceLabel,
  action,
  onClose,
  onReload,
  onOpenExternal,
  onStartWorkspace,
  onOpenFull
}: {
  preview: TaskPreviewData
  sourceLabel: string
  action?: React.ReactNode
  onClose: () => void
  onReload?: () => void
  onOpenExternal: (url: string) => void
  onStartWorkspace?: (task: NormalizedTaskItem) => void
  onOpenFull?: (taskId: string) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const [showLinks, setShowLinks] = useState(false)
  const relatedLinks = useMemo(
    () => (preview.state === 'ready' ? extractRelatedLinks(preview.markdown) : []),
    [preview]
  )

  if (preview.state === 'idle') {
    return null
  }

  const { task } = preview

  return (
    <aside
      aria-label={t('auto.components.TaskPage.splitTaskPreview', 'Task preview')}
      className="flex min-h-0 w-[44%] min-w-[320px] max-w-[580px] shrink-0 flex-col border-l border-border/50 bg-background"
    >
      <div className="flex flex-none items-center justify-between gap-2 border-b border-border/50 bg-muted/25 px-4 py-2">
        <span className="text-2xs font-medium uppercase tracking-[0.1em] text-muted-foreground">
          {t('auto.components.TaskPage.splitPreview', 'Preview')}
        </span>
        <div className="flex items-center gap-1">
          {task.url ? (
            <Button
              variant="outline"
              size="sm"
              className="h-7 px-2 text-xs"
              onClick={() => onOpenExternal(task.url)}
            >
              <ExternalLink className="size-3" />
              {t('auto.components.TaskPage.splitOpenIn', 'Open in {{value0}}', {
                value0: sourceLabel
              })}
            </Button>
          ) : null}
          {action}
          {onStartWorkspace ? (
            <Button size="sm" className="h-7 px-2 text-xs" onClick={() => onStartWorkspace(task)}>
              {t('auto.components.TaskPage.splitStart', 'Start')}
              <ArrowRight className="size-3" />
            </Button>
          ) : null}
          {onOpenFull ? (
            <Button
              variant="ghost"
              size="icon-sm"
              onClick={() => onOpenFull(task.id)}
              aria-label={t('auto.components.TaskPage.splitOpenFullTask', 'Open full task view')}
              title={t('auto.components.TaskPage.splitOpenFullView', 'Open full view')}
            >
              <Maximize2 className="size-3.5" />
            </Button>
          ) : null}
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={onClose}
            aria-label={t('auto.components.TaskPage.splitClosePreview', 'Close preview')}
            title={t('auto.components.TaskPage.splitClosePreviewEsc', 'Close preview (Esc)')}
          >
            <X className="size-3.5" />
          </Button>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-auto px-4 py-4 scrollbar-sleek">
        <h2 className="text-base font-semibold leading-snug text-foreground">{task.title}</h2>

        <div className="mt-2.5 flex flex-wrap items-center gap-2 text-xs">
          {task.status ? (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-border/60 bg-muted/40 px-2 py-0.5 text-2xs text-foreground">
              <span className={cn('size-1.5 rounded-full', statusDotClass(task.category))} />
              {task.status}
            </span>
          ) : null}
          {task.priority ? (
            <span
              className={cn(
                'inline-flex items-center rounded-full border px-2 py-0.5 text-2xs font-medium',
                priorityBadgeClass(task.priority)
              )}
            >
              {task.priority}
            </span>
          ) : null}
          {task.assignees.length > 0 ? (
            <span className="text-2xs text-muted-foreground">{task.assignees.join(', ')}</span>
          ) : null}
          {task.editedAt ? (
            <span className="text-2xs text-muted-foreground">
              {t('auto.components.TaskPage.splitEditedAgo', 'edited {{value0}}', {
                value0: formatCompactRelativeTime(task.editedAt)
              })}
            </span>
          ) : null}
        </div>

        {relatedLinks.length > 0 ? (
          <div className="mt-3 border-t border-border/40 pt-2.5">
            <button
              type="button"
              onClick={() => setShowLinks((v) => !v)}
              className="inline-flex items-center gap-1.5 text-xs text-sky-400 hover:underline"
            >
              <Link2 className="size-3.5" />
              {relatedLinks.length === 1
                ? t('auto.components.TaskPage.splitRelatedLink', '1 related link')
                : t('auto.components.TaskPage.splitRelatedLinks', '{{value0}} related links', {
                    value0: relatedLinks.length
                  })}
            </button>
            {showLinks ? (
              <ul className="mt-1.5 space-y-1 pl-4 text-xs">
                {relatedLinks.map((link) => (
                  <li key={link.url} className="truncate">
                    <button
                      type="button"
                      onClick={() => onOpenExternal(link.url)}
                      className="text-left text-muted-foreground hover:text-foreground hover:underline"
                    >
                      {link.label}
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}

        <div className="mt-4 border-t border-border/40 pt-4">
          {preview.state === 'loading' ? (
            <div
              className="flex items-center gap-2 py-8 text-xs text-muted-foreground"
              aria-busy="true"
            >
              <LoaderCircle className="size-4 animate-spin" />
              {t('auto.components.TaskPage.splitLoadingContent', 'Loading page content...')}
            </div>
          ) : preview.state === 'error' ? (
            <div role="alert" className="flex flex-col items-start gap-2 py-4">
              <p className="text-xs text-destructive">{preview.error}</p>
              {onReload ? (
                <Button variant="outline" size="sm" onClick={onReload}>
                  {t('auto.components.TaskPage.notionRetry', 'Retry')}
                </Button>
              ) : null}
            </div>
          ) : preview.markdown.trim() ? (
            <>
              <CommentMarkdown content={preview.markdown} variant="document" expandImages />
              {preview.truncated ? (
                <p className="mt-4 text-2xs text-muted-foreground">
                  {t(
                    'auto.components.TaskPage.splitTruncated',
                    'This page is long. Open in {{value0}} to read the rest.',
                    {
                      value0: sourceLabel
                    }
                  )}
                </p>
              ) : null}
            </>
          ) : (
            <p className="text-xs text-muted-foreground">
              {t('auto.components.TaskPage.notionNoContent', 'This page has no content.')}
            </p>
          )}
        </div>
      </div>
    </aside>
  )
}
