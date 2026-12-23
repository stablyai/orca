import type React from 'react'
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { statusDotClass } from '../task-page/split-list/TaskPreviewPane'
import type {
  NormalizedTaskItem,
  TaskSortColumn,
  TaskStatusGroup
} from '../task-page/split-list/types'
import { taskAttention } from './quibo-task-items'
import type { QuiboTaskAttentionLookup } from './quibo-task-attention'
import { QuiboTaskCard, QuiboTaskRow, TASK_COLUMNS, WIDE_COLUMN } from './QuiboTaskRow'
import type { QuiboTaskFilters } from './use-quibo-task-filters'

type CollectionProps = {
  filters: QuiboTaskFilters
  attention: QuiboTaskAttentionLookup
  selectedId: string | null
  tabStop: string | null
  /** The Launch button of a task whose ticket waits for it, else null. */
  launchButton: (id: string, tabbable: boolean) => React.ReactNode
  onOpen: (id: string) => void
}

export function QuiboTaskColumns({
  sort,
  sortBy
}: Pick<QuiboTaskFilters, 'sort' | 'sortBy'>): React.JSX.Element {
  const t = useTranslate()
  const column = (id: TaskSortColumn, label: string, className?: string): React.JSX.Element => (
    <button
      type="button"
      onClick={() => sortBy(id)}
      className={cn(
        'truncate rounded-sm text-left outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring',
        className
      )}
    >
      {label}
      {sort.column !== id ? null : sort.direction === 'asc' ? (
        <ArrowUp className="ml-1 inline size-3" />
      ) : (
        <ArrowDown className="ml-1 inline size-3" />
      )}
    </button>
  )
  return (
    <div
      className={cn(
        TASK_COLUMNS,
        'flex-none border-b border-border/50 bg-muted/20 py-1.5 text-2xs font-medium tracking-[0.08em] text-muted-foreground uppercase'
      )}
    >
      {column('title', t('auto.components.TaskPage.splitColumnTitle', 'Title'))}
      {column(
        'priority',
        t('auto.components.TaskPage.splitColumnPriority', 'Priority'),
        WIDE_COLUMN
      )}
      {column(
        'assignee',
        t('auto.components.TaskPage.splitColumnAssignee', 'Assignee'),
        WIDE_COLUMN
      )}
      {column('edited', t('auto.components.TaskPage.splitColumnEdited', 'Edited'), 'text-right')}
    </div>
  )
}

function buttonProps(item: NormalizedTaskItem, props: CollectionProps) {
  const tabbable = item.id === props.tabStop
  return {
    item,
    attention: taskAttention(item, props.attention),
    selected: item.id === props.selectedId,
    tabbable,
    compact: props.filters.compact,
    launch: props.launchButton(item.id, tabbable),
    onOpen: props.onOpen
  }
}

function GroupTitle({ group }: { group: TaskStatusGroup }): React.JSX.Element {
  return (
    <>
      <span className={cn('size-2 shrink-0 rounded-full', statusDotClass(group.category))} />
      <span className="truncate">{group.status}</span>
      <span className="text-2xs text-muted-foreground tabular-nums">({group.items.length})</span>
    </>
  )
}

export function QuiboTaskRows(props: CollectionProps): React.JSX.Element {
  const { groups, visible, collapsed, toggleGroup } = props.filters
  if (!groups) {
    return (
      <div>
        {visible.map((item) => (
          <QuiboTaskRow key={item.id} {...buttonProps(item, props)} />
        ))}
      </div>
    )
  }
  return (
    <div>
      {groups.map((group) => {
        const closed = collapsed.has(group.status)
        return (
          <section key={group.status} aria-label={group.status}>
            <button
              type="button"
              onClick={() => toggleGroup(group.status)}
              aria-expanded={!closed}
              className="flex w-full items-center gap-2 border-b border-border/40 bg-muted/25 px-3 py-1.5 text-xs font-medium text-foreground outline-none hover:bg-muted/45 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            >
              {closed ? (
                <ChevronRight className="size-3.5 text-muted-foreground" />
              ) : (
                <ChevronDown className="size-3.5 text-muted-foreground" />
              )}
              <GroupTitle group={group} />
            </button>
            {closed
              ? null
              : group.items.map((item) => (
                  <QuiboTaskRow key={item.id} {...buttonProps(item, props)} />
                ))}
          </section>
        )
      })}
    </div>
  )
}

export function QuiboTaskBoard(props: CollectionProps): React.JSX.Element {
  return (
    <div className="flex h-full w-max min-w-full gap-3 p-3" data-testid="quibo-tasks-board">
      {(props.filters.groups ?? []).map((group) => (
        <section
          key={group.status}
          aria-label={group.status}
          className="flex min-h-0 w-64 flex-none flex-col rounded-lg border border-border/50 bg-muted/20"
        >
          <header className="flex flex-none items-center gap-2 px-3 py-2 text-xs font-medium text-foreground">
            <GroupTitle group={group} />
          </header>
          <ul className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-2 pb-2 scrollbar-sleek">
            {group.items.map((item) => (
              <QuiboTaskCard key={item.id} {...buttonProps(item, props)} />
            ))}
          </ul>
        </section>
      ))}
    </div>
  )
}
