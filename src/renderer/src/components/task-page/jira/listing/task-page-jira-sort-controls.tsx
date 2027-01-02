import { useLayoutEffect, useRef, useState } from 'react'
import { ArrowDown, ArrowUp } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { ColumnResizeHandle } from '@/components/ui/column-resize-handle'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  getJiraListColumnLabel,
  jiraListColumnVisibility,
  type JiraListColumn,
  type JiraListColumnId,
  type JiraListColumnWidths
} from './jira-list-columns'
import {
  JIRA_MAX_COLUMN_WIDTH,
  JIRA_MIN_COLUMN_WIDTH,
  type JiraColumnFitRequest
} from './jira-list-column-widths'
import type { JiraIssueSortColumn, JiraIssueSortDirection } from './jira-issue-sorter'

// The arrow, its gap and scrollWidth's rounding; reserved so sorting a fitted column never cuts its label.
const SORT_ARROW_WIDTH = 17

type TaskPageJiraSortControlsProps = {
  columns: readonly JiraListColumn[]
  columnWidths: JiraListColumnWidths
  onColumnWidthsChange: (widths: JiraListColumnWidths) => void
  onFitColumn: (request: JiraColumnFitRequest) => void
  direction: JiraIssueSortDirection
  onSort: (column: JiraIssueSortColumn) => void
  orderBy: JiraIssueSortColumn
}

export function TaskPageJiraSortControls({
  columns: visibleColumns,
  columnWidths,
  onColumnWidthsChange,
  onFitColumn,
  direction,
  onSort,
  orderBy
}: TaskPageJiraSortControlsProps): React.JSX.Element {
  const t = useTranslate()
  const columns = visibleColumns.map((column) => ({
    id: column.id,
    label: getJiraListColumnLabel(column.id, t)
  }))
  const directionLabel =
    direction === 'asc'
      ? t('auto.components.TaskPage.jiraSortAscending', 'ascending')
      : t('auto.components.TaskPage.jiraSortDescending', 'descending')
  const nextDirectionLabel =
    direction === 'asc'
      ? t('auto.components.TaskPage.jiraSortDescending', 'descending')
      : t('auto.components.TaskPage.jiraSortAscending', 'ascending')
  const sortByLabel = t('auto.components.TaskPage.jiraSortBy', 'Sort by')
  const toggleDirectionLabel = t(
    'auto.components.TaskPage.jiraToggleSortDirection',
    'Sort {{value0}}',
    { value0: nextDirectionLabel }
  )

  const headerRef = useRef<HTMLDivElement>(null)
  // Unsaved widths depend on the panel, so read them from the header cells.
  const [shownWidths, setShownWidths] = useState<JiraListColumnWidths>({})
  useLayoutEffect(() => {
    const cells = visibleColumns.map(
      (column, index) => [column.id, headerRef.current?.children[index]] as const
    )
    const observer = new ResizeObserver(() => {
      const next: JiraListColumnWidths = {}
      for (const [id, cell] of cells) {
        const width = cell?.getBoundingClientRect().width
        if (width) {
          next[id] = width
        }
      }
      setShownWidths(next)
    })
    for (const [, cell] of cells) {
      if (cell) {
        observer.observe(cell)
      }
    }
    return () => observer.disconnect()
  }, [visibleColumns])
  const currentWidths = { ...shownWidths, ...columnWidths }
  const fitColumn = (column: JiraListColumnId, index: number): void => {
    const label = headerRef.current?.children[index]?.querySelector('span')
    onFitColumn({
      column,
      headerWidth: (label?.scrollWidth ?? 0) + SORT_ARROW_WIDTH,
      widths: currentWidths
    })
  }

  return (
    <>
      <div
        ref={headerRef}
        className="sticky top-0 z-10 grid h-8 flex-none grid-cols-(--jira-cols-md) @3xl:min-w-(--jira-min-md) items-center gap-3 border-b border-border/50 bg-background rail-page-row-gutter text-[11px] font-medium uppercase tracking-[0.08em] text-muted-foreground @max-3xl:!hidden @5xl:grid-cols-(--jira-cols-lg) @5xl:min-w-(--jira-min-lg) @7xl:grid-cols-(--jira-cols-xl) @7xl:min-w-(--jira-min-xl)"
      >
        {columns.map((column, index) => (
          <div
            key={column.id}
            className={cn(
              'relative flex min-w-0 items-center self-stretch',
              jiraListColumnVisibility(column.id)
            )}
          >
            <button
              type="button"
              onClick={() => onSort(column.id)}
              aria-label={
                orderBy === column.id ? `${column.label}, ${directionLabel}` : column.label
              }
              aria-pressed={orderBy === column.id}
              className={cn(
                'flex w-full items-center gap-1 rounded-sm text-left text-[11px] font-semibold tracking-[0.08em] uppercase select-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none',
                (column.id === 'storyPoints' ||
                  column.id === 'originalEstimate' ||
                  column.id === 'remainingEstimate') &&
                  'justify-end text-right'
              )}
            >
              <span className="truncate">{column.label}</span>
              {orderBy === column.id &&
                (direction === 'asc' ? (
                  <ArrowUp aria-hidden="true" className="size-3" />
                ) : (
                  <ArrowDown aria-hidden="true" className="size-3" />
                ))}
            </button>
            <ColumnResizeHandle
              column={column.label}
              width={currentWidths[column.id] ?? JIRA_MIN_COLUMN_WIDTH}
              minWidth={JIRA_MIN_COLUMN_WIDTH}
              maxWidth={JIRA_MAX_COLUMN_WIDTH}
              className="-right-2.5"
              onResize={(width) => onColumnWidthsChange({ ...currentWidths, [column.id]: width })}
              onReset={() => fitColumn(column.id, index)}
            />
          </div>
        ))}
        <span />
      </div>

      <div
        data-testid="jira-mobile-sort-controls"
        className="hidden h-10 flex-none items-center gap-2 border-b border-border/50 bg-background px-3 @max-3xl:!flex"
      >
        <span className="shrink-0 text-[11px] font-semibold tracking-[0.05em] text-muted-foreground uppercase">
          {sortByLabel}
        </span>
        <Select
          value={orderBy}
          onValueChange={(value) => {
            const column = visibleColumns.find((candidate) => candidate.id === value)
            if (column) {
              onSort(column.id)
            }
          }}
        >
          <SelectTrigger
            size="sm"
            aria-label={sortByLabel}
            className="min-w-0 flex-1 border-border/50 bg-background text-xs shadow-none"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {columns.map((column) => (
              <SelectItem key={column.id} value={column.id}>
                {column.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={toggleDirectionLabel}
              onClick={() => onSort(orderBy)}
            >
              {direction === 'asc' ? (
                <ArrowUp aria-hidden="true" className="size-3.5" />
              ) : (
                <ArrowDown aria-hidden="true" className="size-3.5" />
              )}
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={6}>
            {toggleDirectionLabel}
          </TooltipContent>
        </Tooltip>
      </div>
    </>
  )
}
