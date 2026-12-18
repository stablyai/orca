import React from 'react'
import { CircleCheck, CircleX, GitMerge, GitPullRequest, LoaderCircle } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { uiDateTimeFormat } from '@/i18n/ui-intl-formatters'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { formatPrCommentRelativeTime } from '../../../../../../shared/source-control/review-comments/pr-comment-time'

const SPIN = 'animate-spin motion-reduce:animate-none'
const FULL_DATE: Intl.DateTimeFormatOptions = { dateStyle: 'medium', timeStyle: 'short' }

export type ActivityEventIcon = 'ok' | 'bad' | 'run' | 'merged' | 'pr'
export type ActivityEventEntry = {
  type: 'event'
  key: string
  t: number
  agent: boolean
  ic: ActivityEventIcon
  actor?: string | null
  pre?: string
  txt: string
  code?: string | null
  at?: string | null
}
const ICONS: Record<ActivityEventIcon, [typeof CircleCheck, string]> = {
  ok: [CircleCheck, 'text-status-success'],
  bad: [CircleX, 'text-destructive'],
  run: [LoaderCircle, `text-status-warning-text ${SPIN}`],
  merged: [GitMerge, 'text-purple-600 dark:text-purple-400'],
  pr: [GitPullRequest, 'text-muted-foreground/70']
}

export function ActivityEventRow(p: { e: ActivityEventEntry; now: number }): React.JSX.Element {
  const t = useTranslate()
  const { e, now } = p
  const intlLocale = useIntlLocale()
  const [Icon, tone] = ICONS[e.ic]
  // No provider time means no time; the row never claims "now".
  const age = e.at ? formatPrCommentRelativeTime(e.at, now, t) : ''
  const fullDate = age ? uiDateTimeFormat(FULL_DATE, intlLocale).format(new Date(e.at!)) : undefined
  return (
    <div className="flex min-w-0 items-start gap-2 text-xs leading-[1.45] text-muted-foreground">
      <span className="flex size-[18px] shrink-0 items-center justify-center">
        <Icon className={cn('size-3.5', tone)} />
      </span>
      <div className="min-w-0 flex-1 break-words">
        {e.pre && `${e.pre} `}
        {e.actor && <span className="font-medium text-foreground">{e.actor}</span>}
        {e.txt && `${e.actor ? ' ' : ''}${e.txt}`}
        {/* A branch name reads as part of the sentence, in its face. */}
        {e.code && ` ${e.code}`}
      </div>
      {/* The end margin is the comment row's copy and ⋯ buttons, so event times end where comment times do. */}
      {age && (
        <time dateTime={e.at!} title={fullDate} className="me-14 shrink-0 tabular-nums">
          {age}
        </time>
      )}
    </div>
  )
}
