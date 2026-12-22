import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, LoaderCircle } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  NormalizedTaskItem,
  TaskPreviewData,
  TaskSortColumn,
  TaskSortDirection,
  TaskViewTab
} from './types'
import {
  computeStatusChips,
  computeTabCounts,
  filterByViewTab,
  formatCompactRelativeTime,
  groupTasksByStatus,
  sortTasks
} from './task-split-list-model'
import { TaskPreviewPane, priorityBadgeClass, statusDotClass } from './TaskPreviewPane'
import { TaskSplitListToolbar } from './TaskSplitListToolbar'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'

export function TaskSplitList({
  title,
  sourceLabel,
  items,
  loading,
  loadingMore = false,
  hasMore = false,
  error = null,
  query,
  onQueryChange,
  currentUser = null,
  selectedId = null,
  onSelect,
  onOpenFull,
  onReload,
  onLoadMore,
  preview,
  previewAction,
  onClosePreview,
  onReloadPreview,
  onOpenExternal,
  onStartWorkspace,
  toolbarAction
}: {
  title: string
  sourceLabel: string
  items: readonly NormalizedTaskItem[]
  loading: boolean
  loadingMore?: boolean
  hasMore?: boolean
  error?: string | null
  query: string
  onQueryChange: (query: string) => void
  currentUser?: string | null
  selectedId?: string | null
  onSelect: (id: string) => void
  onOpenFull?: (id: string) => void
  onReload: () => void
  onLoadMore?: () => void
  preview?: TaskPreviewData
  previewAction?: React.ReactNode
  onClosePreview?: () => void
  onReloadPreview?: () => void
  onOpenExternal: (url: string) => void
  onStartWorkspace?: (task: NormalizedTaskItem) => void
  toolbarAction?: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const [activeTab, setActiveTab] = useState<TaskViewTab>('all')
  const [selectedStatus, setSelectedStatus] = useState<string>('__all__')
  const [grouped, setGrouped] = useState(true)
  const [compact, setCompact] = useState(false)
  const [sortCol, setSortCol] = useState<TaskSortColumn>('edited')
  const [sortDir, setSortDir] = useState<TaskSortDirection>('desc')
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({})
  const searchRef = useRef<HTMLInputElement>(null)

  const tabCounts = useMemo(() => computeTabCounts(items, currentUser), [items, currentUser])
  const tabFiltered = useMemo(
    () => filterByViewTab(items, activeTab, currentUser),
    [items, activeTab, currentUser]
  )
  const statusChips = useMemo(
    () => computeStatusChips(tabFiltered, t('auto.components.TaskPage.splitTabAll', 'All')),
    [tabFiltered, t]
  )

  const effectiveStatus = statusChips.some((c) => c.key === selectedStatus)
    ? selectedStatus
    : '__all__'

  const visibleItems = useMemo(() => {
    const q = query.trim().toLowerCase()
    const filtered = tabFiltered.filter((item) => {
      if (effectiveStatus !== '__all__') {
        const label = item.status?.trim() || 'No status'
        if (label !== effectiveStatus) {
          return false
        }
      }
      if (!q) {
        return true
      }
      return (
        item.title.toLowerCase().includes(q) ||
        (item.status ?? '').toLowerCase().includes(q) ||
        item.assignees.some((a) => a.toLowerCase().includes(q))
      )
    })
    return sortTasks(filtered, sortCol, sortDir)
  }, [tabFiltered, effectiveStatus, query, sortCol, sortDir])

  const groups = useMemo(
    () => (grouped ? groupTasksByStatus(visibleItems) : []),
    [grouped, visibleItems]
  )

  const flatVisibleOrder = useMemo(() => {
    if (!grouped) {
      return visibleItems
    }
    const ordered: NormalizedTaskItem[] = []
    for (const g of groups) {
      if (!collapsedGroups[g.status]) {
        ordered.push(...g.items)
      }
    }
    return ordered
  }, [grouped, groups, collapsedGroups, visibleItems])

  const handleSort = useCallback((col: TaskSortColumn) => {
    setSortCol((prev) => {
      if (prev === col) {
        setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))
        return prev
      }
      setSortDir(col === 'edited' || col === 'priority' ? 'desc' : 'asc')
      return col
    })
  }, [])

  const toggleGroup = useCallback((status: string) => {
    setCollapsedGroups((prev) => ({ ...prev, [status]: !prev[status] }))
  }, [])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const target = event.target as HTMLElement | null
      const isInput =
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)

      if (event.key === 'Escape' && selectedId && onClosePreview) {
        event.preventDefault()
        onClosePreview()
        return
      }
      if (isInput) {
        return
      }
      if (event.key === '/') {
        event.preventDefault()
        searchRef.current?.focus()
        return
      }
      if (flatVisibleOrder.length === 0) {
        return
      }
      if (event.key === 'j' || event.key === 'ArrowDown') {
        event.preventDefault()
        const idx = flatVisibleOrder.findIndex((t) => t.id === selectedId)
        const next = flatVisibleOrder[Math.min(flatVisibleOrder.length - 1, idx + 1)]
        if (next) {
          onSelect(next.id)
        }
      } else if (event.key === 'k' || event.key === 'ArrowUp') {
        event.preventDefault()
        const idx = flatVisibleOrder.findIndex((t) => t.id === selectedId)
        const prev = flatVisibleOrder[Math.max(0, idx <= 0 ? 0 : idx - 1)]
        if (prev) {
          onSelect(prev.id)
        }
      } else if (event.key === 'Enter' && selectedId && onOpenFull) {
        event.preventDefault()
        onOpenFull(selectedId)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [flatVisibleOrder, selectedId, onSelect, onOpenFull, onClosePreview])

  const renderSortIcon = (col: TaskSortColumn): React.JSX.Element | null => {
    if (sortCol !== col) {
      return null
    }
    return sortDir === 'asc' ? (
      <ArrowUp className="inline size-3" />
    ) : (
      <ArrowDown className="inline size-3" />
    )
  }

  const renderRow = (item: NormalizedTaskItem): React.JSX.Element => {
    const isSelected = item.id === selectedId
    return (
      <button
        key={item.id}
        type="button"
        onClick={() => onSelect(item.id)}
        aria-selected={isSelected}
        className={cn(
          'grid w-full grid-cols-[minmax(0,1fr)_88px_132px_56px] items-center gap-3 border-b border-border/35 px-4 text-left transition-colors',
          compact ? 'py-1.5 text-xs' : 'py-2.5 text-sm',
          isSelected
            ? 'bg-accent/70 text-foreground'
            : 'hover:bg-muted/40 focus-visible:bg-muted/40 focus-visible:outline-none'
        )}
      >
        <div className="flex min-w-0 items-center gap-2">
          <span className={cn('size-1.5 shrink-0 rounded-full', statusDotClass(item.category))} />
          <span className="truncate font-medium text-foreground">{item.title}</span>
        </div>
        <div className="truncate">
          {item.priority ? (
            <span
              className={cn(
                'inline-flex items-center rounded-full border px-1.5 py-0.5 text-2xs font-medium',
                priorityBadgeClass(item.priority)
              )}
            >
              {item.priority}
            </span>
          ) : (
            <span className="text-2xs text-muted-foreground">—</span>
          )}
        </div>
        <span className="truncate text-xs text-muted-foreground">{item.assignees[0] ?? '—'}</span>
        <span className="text-right text-2xs tabular-nums text-muted-foreground">
          {formatCompactRelativeTime(item.editedAt)}
        </span>
      </button>
    )
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-md border border-border/50 bg-background">
      <TaskSplitListToolbar
        title={title}
        activeTab={activeTab}
        onTabChange={setActiveTab}
        tabCounts={tabCounts}
        statusChips={statusChips}
        effectiveStatus={effectiveStatus}
        onStatusChange={setSelectedStatus}
        query={query}
        onQueryChange={onQueryChange}
        searchRef={searchRef}
        grouped={grouped}
        onToggleGrouped={() => setGrouped((g) => !g)}
        compact={compact}
        onToggleCompact={() => setCompact((c) => !c)}
        loading={loading}
        onReload={onReload}
        action={toolbarAction}
      />

      {error ? (
        <div
          role="alert"
          className="flex flex-none items-center justify-between gap-3 border-b border-border/50 px-4 py-2 text-xs text-destructive"
        >
          <span>{error}</span>
          <Button variant="outline" size="sm" onClick={onReload}>
            {t('auto.components.TaskPage.notionRetry', 'Retry')}
          </Button>
        </div>
      ) : null}

      <div className="flex min-h-0 flex-1 overflow-hidden">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          <div className="grid flex-none grid-cols-[minmax(0,1fr)_88px_132px_56px] items-center gap-3 border-b border-border/50 bg-muted/20 px-4 py-1.5 text-2xs font-medium uppercase tracking-[0.08em] text-muted-foreground">
            <button
              type="button"
              onClick={() => handleSort('title')}
              className="flex items-center gap-1 text-left hover:text-foreground"
            >
              {t('auto.components.TaskPage.splitColumnTitle', 'Title')} {renderSortIcon('title')}
            </button>
            <button
              type="button"
              onClick={() => handleSort('priority')}
              className="flex items-center gap-1 text-left hover:text-foreground"
            >
              {t('auto.components.TaskPage.splitColumnPriority', 'Priority')}{' '}
              {renderSortIcon('priority')}
            </button>
            <button
              type="button"
              onClick={() => handleSort('assignee')}
              className="flex items-center gap-1 text-left hover:text-foreground"
            >
              {t('auto.components.TaskPage.splitColumnAssignee', 'Assignee')}{' '}
              {renderSortIcon('assignee')}
            </button>
            <button
              type="button"
              onClick={() => handleSort('edited')}
              className="flex items-center justify-end gap-1 text-right hover:text-foreground"
            >
              {t('auto.components.TaskPage.splitColumnEdited', 'Edited')} {renderSortIcon('edited')}
            </button>
          </div>

          <div className="min-h-0 flex-1 overflow-auto scrollbar-sleek">
            {loading ? (
              <div className="divide-y divide-border/40" aria-busy="true">
                {[0, 1, 2, 3, 4].map((row) => (
                  <div key={row} className="px-4 py-3">
                    <div className="h-4 w-2/3 animate-pulse rounded bg-muted/70" />
                  </div>
                ))}
              </div>
            ) : visibleItems.length === 0 ? (
              error ? null : (
                <p className="px-4 py-10 text-center text-sm text-muted-foreground">
                  {t(
                    'auto.components.TaskPage.splitNoMatches',
                    'No tasks match the current filters.'
                  )}
                </p>
              )
            ) : grouped ? (
              <div>
                {groups.map((group) => {
                  const collapsed = Boolean(collapsedGroups[group.status])
                  return (
                    <section key={group.status} aria-label={group.status}>
                      <button
                        type="button"
                        onClick={() => toggleGroup(group.status)}
                        aria-expanded={!collapsed}
                        className="flex w-full items-center gap-2 border-b border-border/40 bg-muted/25 px-3 py-1.5 text-xs font-medium text-foreground hover:bg-muted/45"
                      >
                        {collapsed ? (
                          <ChevronRight className="size-3.5 text-muted-foreground" />
                        ) : (
                          <ChevronDown className="size-3.5 text-muted-foreground" />
                        )}
                        <span
                          className={cn('size-2 rounded-full', statusDotClass(group.category))}
                        />
                        <span>{group.status}</span>
                        <span className="text-2xs tabular-nums text-muted-foreground">
                          ({group.items.length})
                        </span>
                      </button>
                      {collapsed ? null : <div>{group.items.map(renderRow)}</div>}
                    </section>
                  )
                })}
              </div>
            ) : (
              <div>{visibleItems.map(renderRow)}</div>
            )}

            {hasMore && onLoadMore ? (
              <div className="flex justify-center border-t border-border/40 py-3">
                <Button variant="outline" size="sm" onClick={onLoadMore} disabled={loadingMore}>
                  {loadingMore ? <LoaderCircle className="size-3.5 animate-spin" /> : null}
                  {t('auto.components.TaskPage.splitLoadMore', 'Load more')}
                </Button>
              </div>
            ) : null}
          </div>

          <div className="flex flex-none items-center justify-between border-t border-border/40 bg-muted/20 px-3 py-1 text-2xs text-muted-foreground">
            <span>
              {t('auto.components.TaskPage.splitShownCount', '{{value0}} of {{value1}} tasks', {
                value0: visibleItems.length,
                value1: items.length
              })}
            </span>
            <span className="hidden sm:inline">
              {t(
                'auto.components.TaskPage.splitKeyboardHint',
                'j/k navigate · / search · Enter open · Esc close'
              )}
            </span>
          </div>
        </div>

        {preview && preview.state !== 'idle' && onClosePreview ? (
          <TaskPreviewPane
            preview={preview}
            sourceLabel={sourceLabel}
            action={previewAction}
            onClose={onClosePreview}
            onReload={onReloadPreview}
            onOpenExternal={onOpenExternal}
            onStartWorkspace={onStartWorkspace}
            onOpenFull={onOpenFull}
          />
        ) : null}
      </div>
    </div>
  )
}
