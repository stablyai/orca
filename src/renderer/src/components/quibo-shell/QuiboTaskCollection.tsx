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
import type { QuiboTaskFactsLookup } from './quibo-task-facts'
import {
  QuiboTaskCard,
  QuiboTaskRow,
  TASK_COLUMNS,
  WIDE_COLUMN,
  WIDEST_COLUMN
} from './QuiboTaskRow'
import { INTERNAL_GROUP, type QuiboTaskFilters } from './use-quibo-task-filters'

type CollectionProps = {
  filters: QuiboTaskFilters
  attention: QuiboTaskAttentionLookup
  facts: QuiboTaskFactsLookup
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
      <span className={cn(WIDEST_COLUMN, 'truncate normal-case')}>
        {t('quibo.shell.tasks.columnStage', 'Stage')}
      </span>
      <span className={cn(WIDEST_COLUMN, 'truncate normal-case')}>
        {t('quibo.shell.tasks.columnAgents', 'Agents')}
      </span>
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
    facts: props.facts.byTaskId.get(item.id) ?? (props.facts.complete ? null : undefined),
    attention: taskAttention(item, props.attention),
    selected: item.id === props.selectedId,
    tabbable,
    compact: props.filters.compact,
    launch: props.launchButton(item.id, tabbable),
    onOpen: props.onOpen
  }
}

function StatusTitle({ group }: { group: TaskStatusGroup }): React.JSX.Element {
  return (
    <>
      <span className={cn('size-2 shrink-0 rounded-full', statusDotClass(group.category))} />
      <span className="truncate">{group.status}</span>
      <GroupCount items={group.items} />
    </>
  )
}

const GroupCount = ({ items }: { items: readonly NormalizedTaskItem[] }): React.JSX.Element => (
  <span className="text-2xs text-muted-foreground tabular-nums">({items.length})</span>
)

function InternalTitle({ items }: { items: readonly NormalizedTaskItem[] }): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      <span className="truncate">{t('quibo.shell.tasks.internal', 'Internal')}</span>
      <GroupCount items={items} />
    </>
  )
}

function RowGroup({
  id,
  label,
  title,
  note,
  items,
  collection
}: {
  id: string
  label: string
  title: React.ReactNode
  note?: string
  items: readonly NormalizedTaskItem[]
  collection: CollectionProps
}): React.JSX.Element {
  const { collapsed, toggleGroup } = collection.filters
  const closed = collapsed.has(id)
  return (
    <section aria-label={label}>
      <button
        type="button"
        onClick={() => toggleGroup(id)}
        aria-expanded={!closed}
        className="flex w-full items-center gap-2 border-b border-border/40 bg-muted/25 px-3 py-1.5 text-xs font-medium text-foreground outline-none hover:bg-muted/45 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      >
        {closed ? (
          <ChevronRight className="size-3.5 text-muted-foreground" />
        ) : (
          <ChevronDown className="size-3.5 text-muted-foreground" />
        )}
        {title}
        {note ? (
          <span className="ml-auto hidden truncate font-normal text-muted-foreground @lg:inline">
            {note}
          </span>
        ) : null}
      </button>
      {closed
        ? null
        : items.map((item) => <QuiboTaskRow key={item.id} {...buttonProps(item, collection)} />)}
    </section>
  )
}

export function QuiboTaskRows(props: CollectionProps): React.JSX.Element {
  const t = useTranslate()
  const { groups, internal, others } = props.filters
  return (
    <div>
      {internal.length > 0 ? (
        <RowGroup
          id={INTERNAL_GROUP}
          label={t('quibo.shell.tasks.internal', 'Internal')}
          title={<InternalTitle items={internal} />}
          note={t('quibo.shell.tasks.internalGroupNote', 'Standing agent tasks · no Notion sync')}
          items={internal}
          collection={props}
        />
      ) : null}
      {groups
        ? groups.map((group) => (
            <RowGroup
              key={group.status}
              id={group.status}
              label={group.status}
              title={<StatusTitle group={group} />}
              items={group.items}
              collection={props}
            />
          ))
        : others.map((item) => <QuiboTaskRow key={item.id} {...buttonProps(item, props)} />)}
    </div>
  )
}

function BoardColumn({
  label,
  title,
  items,
  collection
}: {
  label: string
  title: React.ReactNode
  items: readonly NormalizedTaskItem[]
  collection: CollectionProps
}): React.JSX.Element {
  return (
    <section
      aria-label={label}
      className="flex min-h-0 w-64 flex-none flex-col rounded-lg border border-border/50 bg-muted/20"
    >
      <header className="flex flex-none items-center gap-2 px-3 py-2 text-xs font-medium text-foreground">
        {title}
      </header>
      <ul className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-2 pb-2 scrollbar-sleek">
        {items.map((item) => (
          <QuiboTaskCard key={item.id} {...buttonProps(item, collection)} />
        ))}
      </ul>
    </section>
  )
}

export function QuiboTaskBoard(props: CollectionProps): React.JSX.Element {
  const t = useTranslate()
  const { groups, internal } = props.filters
  return (
    <div className="flex h-full w-max min-w-full gap-3 p-3" data-testid="quibo-tasks-board">
      {internal.length > 0 ? (
        <BoardColumn
          label={t('quibo.shell.tasks.internal', 'Internal')}
          title={<InternalTitle items={internal} />}
          items={internal}
          collection={props}
        />
      ) : null}
      {(groups ?? []).map((group) => (
        <BoardColumn
          key={group.status}
          label={group.status}
          title={<StatusTitle group={group} />}
          items={group.items}
          collection={props}
        />
      ))}
    </div>
  )
}
