import { useCallback } from 'react'
import { CalendarDays, Circle, CircleCheck } from 'lucide-react'
import type { LarkTask, LarkTaskList } from '#shared/work-items/lark-tasks'
import { uiDateTimeFormat } from '@/i18n/ui-intl-formatters'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { requestLark, useLarkPages } from './use-lark-tasks'
import { MoreLarkRows } from './LarkFeedback'

const date: Intl.DateTimeFormatOptions = { dateStyle: 'medium', timeZone: 'UTC' }
const dateTime: Intl.DateTimeFormatOptions = { dateStyle: 'medium', timeStyle: 'short' }

export function LarkDue({ due }: { due: LarkTask['due'] }) {
  if (!due) {
    return null
  }
  return (
    <span className="inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
      <CalendarDays className="size-3.5" />
      {uiDateTimeFormat(due.allDay ? date : dateTime).format(due.timestamp)}
    </span>
  )
}

type Props = { list: string; completed: boolean; onSelect: (task: LarkTask) => void }

export function LarkTaskRows({
  list,
  completed,
  onSelect,
  section
}: Props & { section?: LarkTaskList }) {
  const t = useTranslate()
  const fetchPage = useCallback(
    (cursor?: string) =>
      requestLark({ op: 'tasks', list, completed, section: section?.guid, cursor }),
    [list, completed, section]
  )
  const page = useLarkPages(fetchPage)
  return (
    <section className={cn('flex min-h-0 flex-col', section ? 'w-72 shrink-0 gap-2' : 'flex-1')}>
      {section && (
        <h3 className="flex items-center gap-2 px-1 text-sm font-medium">
          <span className="truncate">
            {section.name || t('larkTasks.defaultSection', 'Unsectioned')}
          </span>
          {!page.pending && !page.error && (
            <span className="text-xs tabular-nums text-muted-foreground">
              {page.items.length}
              {page.cursor ? '+' : ''}
            </span>
          )}
        </h3>
      )}
      <div
        className={cn(
          'scrollbar-sleek min-h-0 overflow-y-auto',
          section ? 'space-y-2 pb-4' : 'divide-y divide-border'
        )}
      >
        {page.items.map((row) => {
          const Icon = row.completed ? CircleCheck : Circle
          return (
            <button
              type="button"
              key={row.guid}
              onClick={() => onSelect(row)}
              className={cn(
                'flex w-full cursor-pointer gap-2 text-left text-[13px] transition-colors outline-none hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset',
                section
                  ? 'items-start rounded-xl border border-border bg-card p-3 text-card-foreground shadow-xs'
                  : 'items-center px-(--rail-page-gutter) py-3'
              )}
            >
              <Icon className={cn('size-4 shrink-0 text-muted-foreground', section && 'mt-0.5')} />
              <span
                className={cn(
                  'flex min-w-0 flex-1 gap-2',
                  section ? 'flex-col' : 'items-center justify-between'
                )}
              >
                <span
                  dir="auto"
                  className={section ? 'line-clamp-4 whitespace-normal wrap-anywhere' : 'truncate'}
                >
                  {row.title}
                </span>
                <LarkDue due={row.due} />
              </span>
            </button>
          )
        })}
        {!page.pending && !page.error && !page.items.length && (
          <p className="py-5 text-center text-xs text-muted-foreground">
            {completed
              ? t('larkTasks.noDone', 'No completed tasks')
              : t('larkTasks.noOpen', 'No open tasks')}
          </p>
        )}
        <MoreLarkRows page={page} />
      </div>
    </section>
  )
}

export function LarkBoard(props: Props) {
  const { list } = props
  const fetchPage = useCallback(
    (cursor?: string) => requestLark({ op: 'sections', list, cursor }),
    [list]
  )
  const page = useLarkPages(fetchPage)
  if (!page.pending && !page.error && !page.items.length) {
    return <LarkTaskRows {...props} />
  }
  return (
    <div className="scrollbar-sleek flex min-h-0 flex-1 gap-4 overflow-x-auto px-(--rail-page-gutter) pt-4">
      {page.items.map((section) => (
        <LarkTaskRows key={section.guid} {...props} section={section} />
      ))}
      {(page.pending || page.error || page.cursor) && (
        <div className="min-w-56 shrink-0">
          <MoreLarkRows page={page} />
        </div>
      )}
    </div>
  )
}
