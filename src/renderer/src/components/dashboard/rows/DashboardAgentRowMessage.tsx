import { useEffect } from 'react'
import { cn } from '@/lib/class-names'
import {
  CommentMarkdownAsync,
  preloadCommentMarkdown
} from '@/components/comment-markdown/comment-markdown-lazy'
import { useTranslate } from '@/i18n/use-translate'

type DashboardAgentRowMessageProps = {
  expanded: boolean
  /** A request ended the turn; a crash that cut it off reads failed instead. */
  isInterrupted: boolean
  /** Whether that request was the user's Stop; a newer send replacing the turn names no one. */
  stoppedByUser: boolean
  lastAssistantMessage: string
  previewTitle?: string
}

export function DashboardAgentRowMessage({
  expanded,
  isInterrupted,
  stoppedByUser,
  lastAssistantMessage,
  previewTitle
}: DashboardAgentRowMessageProps): React.JSX.Element | null {
  const t = useTranslate()
  // Warm the sidebar’s only boot-visible markdown chunk on mount rather than waiting for text.
  useEffect(preloadCommentMarkdown, [])
  // Reserve the collapsed message slot so incoming/cleared assistant text cannot shift row height.
  if (!isInterrupted && !lastAssistantMessage) {
    return expanded ? null : (
      <div className="mt-0.5 pl-5 text-[10px] leading-snug text-muted-foreground/70"> </div>
    )
  }

  return (
    <div className="mt-0.5 flex min-w-0 items-start gap-1.5 pl-5">
      {isInterrupted ? (
        <span
          className="shrink-0 text-[10px] leading-snug text-muted-foreground/80"
          aria-label={
            stoppedByUser
              ? t(
                  'auto.components.dashboard.DashboardAgentRowMessage.1ec01cef03',
                  'Interrupted by user'
                )
              : t('auto.components.activity.ActivityPrototypePage.interrupted', 'Interrupted')
          }
        >
          {t('auto.components.dashboard.DashboardAgentRowMessage.0a01046763', 'interrupted')}
        </span>
      ) : null}
      {lastAssistantMessage ? (
        <CommentMarkdownAsync
          content={lastAssistantMessage}
          singleTildeStrikethrough={false}
          // Animate natural markdown height with CSS instead of JS measurement.
          className={cn(
            'min-w-0 flex-1 overflow-hidden text-[10px] leading-snug text-muted-foreground/80',
            'transition-[height] duration-200 ease-out [interpolate-size:allow-keywords]',
            expanded ? 'h-auto' : 'h-[1lh]',
            !expanded &&
              'truncate whitespace-nowrap [&_*]:inline [&_*]:!whitespace-nowrap [&_*]:!m-0 [&_*]:!p-0 [&_ul]:list-none [&_ol]:list-none [&_br]:hidden'
          )}
          title={!expanded ? (previewTitle ?? lastAssistantMessage) : undefined}
        />
      ) : null}
    </div>
  )
}
