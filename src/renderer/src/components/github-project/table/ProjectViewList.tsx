import React, { useCallback, useMemo, useState } from 'react'
import { ArrowDown, ArrowUp, ArrowUpDown, Columns3 } from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { cn } from '@/lib/class-names'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { LIST_TABLE_SPAN_TRACKS_CLASS } from '@/lib/list-interaction/list-table-layout'
import ColumnResizeHandle, { type GetPairWidths } from './ColumnResizeHandle'
import ProjectGroupHeader from '../ProjectGroupHeader'
import ProjectRow from './ProjectRow'
import type { VisibleProjectTable } from '../view/project-row-filtering'
import { ProjectItemsEmptyState } from '../view/ProjectViewStates'
import { groupRows, sortRows } from '../../../../../shared/github/projects/project-group-sort'
import { getAvailableColumns, loadHiddenColumns, saveHiddenColumns } from './columns'
import {
  ACTION_COLUMN_WIDTH,
  resizeColumns,
  type ColumnLayout,
  type ResizeColumnPair,
  loadColumnWidths,
  MIN_COLUMN_WIDTH,
  resolveWidth,
  saveColumnWidths
} from './column-widths'
import type {
  GitHubIssueType,
  GitHubProjectField,
  GitHubProjectFieldMutationValue,
  GitHubProjectRow,
  GitHubProjectSortDirection,
  GitHubProjectTable
} from '../../../../../shared/github/projects/project-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { useTranslate } from '@/i18n/use-translate'
import { useBotsEnabled, useHasReachableBot } from '@/lib/bot-catalog'

type SortOverride = { fieldId: string; direction: GitHubProjectSortDirection }

const PROJECT_FROZEN_COLUMN_HEADER_SURFACE_CLASS =
  '[background:color-mix(in_srgb,var(--background)_95%,var(--muted))]'

function buildProjectGridTemplate(
  fields: GitHubProjectField[],
  widths: Readonly<Record<string, number>>
): string {
  // Frozen columns need deterministic pixel widths for the second column’s sticky offset.
  const cols = fields.map((field, index) =>
    index < 2
      ? `${resolveWidth(field, index, widths)}px`
      : `minmax(${MIN_COLUMN_WIDTH}px, ${resolveWidth(field, index, widths)}fr)`
  )
  cols.push(`${ACTION_COLUMN_WIDTH}px`)
  return cols.join(' ')
}

type Props = {
  table: VisibleProjectTable
  onOpenDialog?: (row: GitHubProjectRow) => void
  onEditField?: (
    row: GitHubProjectRow,
    fieldId: string,
    value: GitHubProjectFieldMutationValue | null
  ) => void
  onEditAssignees?: (row: GitHubProjectRow, add: string[], remove: string[]) => void
  onEditLabels?: (row: GitHubProjectRow, add: string[], remove: string[]) => void
  onEditIssueType?: (row: GitHubProjectRow, issueType: GitHubIssueType | null) => void
  onStartWork?: (row: GitHubProjectRow) => void
  onOpenInBrowser?: (row: GitHubProjectRow) => void
  sourceTarget: RuntimeClientTarget
}

export default function ProjectViewList({
  table,
  onOpenDialog,
  onEditField,
  onEditAssignees,
  onEditLabels,
  onEditIssueType,
  onStartWork,
  onOpenInBrowser,
  sourceTarget
}: Props): React.JSX.Element {
  const hasReachableBot = useHasReachableBot(useBotsEnabled())
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set())
  // Include the project id so colliding view ids cannot share view-local preferences.
  const scopeKey = `${table.project.id}:${table.selectedView.id}`
  const [sortOverrideByScope, setSortOverrideByScope] = useState<
    Readonly<Record<string, SortOverride | null | undefined>>
  >({})
  const sortOverride = sortOverrideByScope[scopeKey] ?? null
  const availableFields = useMemo(
    () => getAvailableColumns(table.selectedView),
    [table.selectedView]
  )
  // Load by scope before paint so switching views cannot briefly show prior column preferences.
  const persistedHidden = useMemo(() => loadHiddenColumns(scopeKey), [scopeKey])
  const [hiddenByScope, setHiddenByScope] = useState<
    Readonly<Record<string, ReadonlySet<string> | undefined>>
  >({})
  const hidden = hiddenByScope[scopeKey] ?? persistedHidden
  const fields = useMemo(
    () => availableFields.filter((f) => !hidden.has(f.id)),
    [availableFields, hidden]
  )

  const persistedWidths = useMemo(() => loadColumnWidths(scopeKey), [scopeKey])
  const [widthsByScope, setWidthsByScope] = useState<
    Readonly<Record<string, ColumnLayout | undefined>>
  >({})
  const { widths } = widthsByScope[scopeKey] ?? persistedWidths

  // Read the last committed weights at gesture start so dragging skips rendering every row.
  const getPairWidths = useLatestHandler((index: number) => ({
    widthA: resolveWidth(fields[index], index, widths),
    widthB: resolveWidth(fields[index + 1], index + 1, widths)
  }))

  const setColumnPair = useCallback<ResizeColumnPair>(
    (pair, delta) => {
      setWidthsByScope((prev) => {
        const currentWidths = prev[scopeKey] ?? persistedWidths
        const updated = resizeColumns(currentWidths, pair, delta)
        if (updated === currentWidths) {
          return prev
        }
        saveColumnWidths(scopeKey, updated)
        return { ...prev, [scopeKey]: updated }
      })
    },
    [persistedWidths, scopeKey]
  )

  const gridTemplate = useMemo(() => buildProjectGridTemplate(fields, widths), [fields, widths])

  const handleListScroll = useCallback((event: React.UIEvent<HTMLDivElement>): void => {
    // Update the frozen-column offset without rerendering every project row on scroll.
    event.currentTarget.style.setProperty(
      '--project-scroll-left',
      `${event.currentTarget.scrollLeft}px`
    )
  }, [])

  const toggleColumn = (fieldId: string): void => {
    setHiddenByScope((prev) => {
      const next = new Set(prev[scopeKey] ?? persistedHidden)
      if (next.has(fieldId)) {
        next.delete(fieldId)
      } else {
        next.add(fieldId)
      }
      saveHiddenColumns(scopeKey, next)
      return { ...prev, [scopeKey]: next }
    })
  }

  const effectiveTable = useMemo<GitHubProjectTable>(() => {
    if (!sortOverride) {
      return table
    }
    const field = fields.find((f) => f.id === sortOverride.fieldId)
    if (!field) {
      return table
    }
    return {
      ...table,
      selectedView: {
        ...table.selectedView,
        sortByFields: [{ field, direction: sortOverride.direction }]
      }
    }
  }, [table, fields, sortOverride])

  const groups = useMemo(() => {
    // Sort before grouping because groupRows preserves input order within each bucket.
    const sorted = sortRows(effectiveTable, effectiveTable.rows)
    return groupRows(effectiveTable, sorted)
  }, [effectiveTable])

  const handleSortClick = (fieldId: string): void => {
    setSortOverrideByScope((prev) => {
      const current = prev[scopeKey] ?? null
      const next: SortOverride | null =
        !current || current.fieldId !== fieldId
          ? { fieldId, direction: 'ASC' }
          : current.direction === 'ASC'
            ? { fieldId, direction: 'DESC' }
            : null
      return { ...prev, [scopeKey]: next }
    })
  }

  if (table.rows.length === 0) {
    return <ProjectItemsEmptyState table={table} />
  }

  const activeSort: SortOverride | null = sortOverride
    ? sortOverride
    : effectiveTable.selectedView.sortByFields[0]
      ? {
          fieldId: effectiveTable.selectedView.sortByFields[0].field.id,
          direction: effectiveTable.selectedView.sortByFields[0].direction
        }
      : null

  return (
    <div
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-auto scrollbar-sleek"
      style={{ '--project-scroll-left': '0px' } as React.CSSProperties}
      onScroll={handleListScroll}
    >
      {/* Why: one shared width keeps header, collapsed groups and rows aligned; frozen columns use translateX, not sticky. */}
      <div className={LIST_TABLE_SPAN_TRACKS_CLASS} style={{ gridTemplateColumns: gridTemplate }}>
        <ProjectHeaderRow
          fields={fields}
          availableFields={availableFields}
          hidden={hidden}
          onToggleColumn={toggleColumn}
          activeSort={activeSort}
          onSortClick={handleSortClick}
          getPairWidths={getPairWidths}
          onResizeColumn={setColumnPair}
        />
        {groups.map((g) => {
          const expanded = !collapsed.has(g.key)
          return (
            // Keep frozen cells and resize handles from painting over the sticky header.
            <div key={g.key} className="isolate" style={{ gridTemplateColumns: 'inherit' }}>
              {table.selectedView.groupByFields[0] ? (
                <ProjectGroupHeader
                  group={g}
                  groupFieldName={table.selectedView.groupByFields[0].name}
                  expanded={expanded}
                  onToggle={() => {
                    setCollapsed((prev) => {
                      const next = new Set(prev)
                      if (next.has(g.key)) {
                        next.delete(g.key)
                      } else {
                        next.add(g.key)
                      }
                      return next
                    })
                  }}
                />
              ) : null}
              {expanded
                ? g.rows.map((row) => (
                    <ProjectRow
                      key={row.id}
                      row={row}
                      fields={fields}
                      getPairWidths={getPairWidths}
                      onResizeColumn={setColumnPair}
                      editable
                      onOpenDialog={() => onOpenDialog?.(row)}
                      onEditField={(fieldId, value) => onEditField?.(row, fieldId, value)}
                      onEditAssignees={(add, remove) => onEditAssignees?.(row, add, remove)}
                      onEditLabels={(add, remove) => onEditLabels?.(row, add, remove)}
                      onEditIssueType={(issueType) => onEditIssueType?.(row, issueType)}
                      onStartWork={() => onStartWork?.(row)}
                      onOpenInBrowser={() => onOpenInBrowser?.(row)}
                      sourceHost={table.project.host}
                      sourceTarget={sourceTarget}
                      hasReachableBot={hasReachableBot}
                    />
                  ))
                : null}
            </div>
          )
        })}
      </div>
    </div>
  )
}

function ProjectHeaderRow({
  fields,
  availableFields,
  hidden,
  onToggleColumn,
  activeSort,
  onSortClick,
  getPairWidths,
  onResizeColumn
}: {
  fields: GitHubProjectField[]
  availableFields: GitHubProjectField[]
  hidden: ReadonlySet<string>
  onToggleColumn: (fieldId: string) => void
  activeSort: SortOverride | null
  onSortClick: (fieldId: string) => void
  getPairWidths: GetPairWidths
  onResizeColumn: ResizeColumnPair
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div
      className="sticky top-0 z-10 grid items-center gap-3 border-b border-border/60 bg-background/95 px-3 py-2 text-[11px] font-medium uppercase tracking-wide text-muted-foreground backdrop-blur"
      style={{ gridTemplateColumns: 'inherit' }}
    >
      {fields.map((f, idx) => {
        const isActive = activeSort?.fieldId === f.id
        const Icon = isActive ? (activeSort.direction === 'ASC' ? ArrowUp : ArrowDown) : ArrowUpDown
        // Resize only between fields; the trailing fixed action column cannot supply width.
        const next = fields[idx + 1]
        const frozen = idx < 2
        return (
          <div
            key={f.id}
            className={cn(
              'flex min-w-0 items-center',
              !frozen && 'relative z-0',
              frozen &&
                cn(
                  idx === 0 ? 'z-30' : 'z-20',
                  'relative backdrop-blur before:absolute before:-left-3 before:top-0 before:bottom-0 before:w-3 before:bg-inherit',
                  PROJECT_FROZEN_COLUMN_HEADER_SURFACE_CLASS
                ),
              idx === 1 && 'border-r border-border/50'
            )}
            style={
              frozen ? { transform: 'translateX(var(--project-scroll-left, 0px))' } : undefined
            }
          >
            <button
              type="button"
              onClick={() => onSortClick(f.id)}
              className={cn(
                'group flex min-w-0 flex-1 items-center gap-1 truncate text-left uppercase tracking-wide hover:text-foreground',
                isActive && 'text-foreground'
              )}
              aria-label={t(
                'auto.components.github.project.ProjectViewList.eddfc7a794',
                'Sort by {{value0}}',
                { value0: f.name }
              )}
            >
              <span className="truncate">{f.name}</span>
              <Icon
                className={cn(
                  'size-3 shrink-0 transition-opacity',
                  isActive ? 'opacity-100' : 'opacity-0 group-hover:opacity-60'
                )}
              />
            </button>
            {next ? (
              <ColumnResizeHandle
                columnIndex={idx}
                fieldName={f.name}
                fieldId={f.id}
                nextFieldId={next.id}
                getPairWidths={getPairWidths}
                onResize={onResizeColumn}
              />
            ) : null}
          </div>
        )
      })}
      <div className="flex items-center justify-end">
        <Popover>
          <PopoverTrigger asChild>
            <button
              type="button"
              aria-label={t(
                'auto.components.github.project.ProjectViewList.f949f5b2b7',
                'Configure columns'
              )}
              className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <Columns3 className="size-3.5" />
            </button>
          </PopoverTrigger>
          <PopoverContent align="end" className="w-56" wheelScroll>
            <div className="popover-scroll-content scrollbar-sleek p-1">
              <div className="px-2 py-1 text-[10px] uppercase tracking-wide text-muted-foreground">
                {t('auto.components.github.project.ProjectViewList.989f81dc2a', 'Columns')}
              </div>
              {availableFields.map((f) => {
                // Keep TITLE visible because it supplies the row’s identity and open action.
                const locked = f.dataType === 'TITLE'
                const visible = !hidden.has(f.id)
                return (
                  <label
                    key={f.id}
                    className={cn(
                      'flex w-full cursor-pointer items-center gap-2 rounded px-2 py-1 text-xs hover:bg-muted/50',
                      locked && 'cursor-not-allowed opacity-60'
                    )}
                  >
                    <input
                      type="checkbox"
                      checked={visible}
                      disabled={locked}
                      onChange={() => onToggleColumn(f.id)}
                      className="size-3.5"
                    />
                    <span className="truncate">{f.name}</span>
                  </label>
                )
              })}
            </div>
          </PopoverContent>
        </Popover>
      </div>
    </div>
  )
}
