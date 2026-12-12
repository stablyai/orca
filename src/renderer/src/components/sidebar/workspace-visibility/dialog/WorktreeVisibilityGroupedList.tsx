import React, { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { VirtualizedList } from '@/components/ui/virtualized-list'
import { MiddleEllipsisLabel } from '@/components/new-workspace/run-target/MiddleEllipsisLabel'
import { useTranslate } from '@/i18n/use-translate'
import type { CustomWorktreeVisibilitySource } from '../../../../../../shared/repository/repo-types'
import type { DetectedWorktree } from '../../../../../../shared/worktree/types'
import type { WorktreeVisibilitySourceRow } from '../sources/worktree-visibility-source-rows'
import type { WorktreeVisibilityListItem } from './worktree-visibility-list-model'
import { WorktreeVisibilitySourceHeading } from './WorktreeVisibilitySourceHeading'

// Fixed heights keep windowed scrolling exact: 32px rows, headings add 6px of air above.
const WORKTREE_ROW_HEIGHT_PX = 32
const PAGE_STEP = 8
// 6px of air plus the 32px row; matches the heading's pt-1.5 + h-8.
const SOURCE_HEADING_HEIGHT_PX = 38

type Props = {
  items: readonly WorktreeVisibilityListItem[]
  /** A new query restarts keyboard position at the first match. */
  query: string
  scrollElement: HTMLDivElement | null
  busyPath: string | null
  /** Source switches and Show buttons wait while a scan or write is in flight. */
  disabled: boolean
  onShow: (worktreePath: string) => void
  onToggle: (source: WorktreeVisibilitySourceRow, enabled: boolean) => void
  onUseGlobal: (source: WorktreeVisibilitySourceRow) => void
  onRemove: (source: CustomWorktreeVisibilitySource) => void
  onOpenGlobalSettings: () => void
  /** ArrowUp past the first row returns to the search field. */
  onExitTop?: () => void
}

const getItemKey = (item: WorktreeVisibilityListItem): string => item.key

export function WorktreeVisibilityGroupedList({
  items,
  query,
  scrollElement,
  busyPath,
  disabled,
  onShow,
  onToggle,
  onUseGlobal,
  onRemove,
  onOpenGlobalSettings,
  onExitTop
}: Props): React.JSX.Element {
  const t = useTranslate()
  // The index is kept with the key so removing the active row (Show) lands on its neighbour.
  const [active, setActive] = useState<{ key: string; index: number } | null>(null)
  const [menuKey, setMenuKey] = useState<string | null>(null)
  const [activeQuery, setActiveQuery] = useState(query)
  if (activeQuery !== query) {
    setActiveQuery(query)
    setActive(null)
  }
  const gridRef = useRef<HTMLDivElement>(null)
  const focusPendingRef = useRef(false)
  // A row shown from the keyboard keeps focus on it until the refresh removes it, then its neighbour takes focus.
  const showingKeyRef = useRef<string | null>(null)
  const stickyKeys = useMemo(
    () => new Set(items.filter((item) => item.kind === 'source').map(getItemKey)),
    [items]
  )
  const activeIndex = active ? items.findIndex((item) => item.key === active.key) : -1
  const effectiveIndex =
    activeIndex !== -1 ? activeIndex : Math.min(active?.index ?? 0, items.length - 1)
  const effectiveKey = items[effectiveIndex]?.key

  const findRow = useCallback(
    (key: string) =>
      scrollElement?.querySelector<HTMLElement>(`[data-row-key="${CSS.escape(key)}"]`) ?? null,
    [scrollElement]
  )

  // Focus follows the keyboard; windowed rows mount a frame after the active index moves.
  useLayoutEffect(() => {
    // Why body counts: removing the focused row (a finished Show) drops focus to the body.
    const active = document.activeElement
    const listOwnsFocus =
      active === null || active === document.body || gridRef.current?.contains(active) === true
    const showingKey = showingKeyRef.current
    if (showingKey !== null) {
      const stillListed = items.some((item) => item.key === showingKey)
      if (stillListed && busyPath !== null && listOwnsFocus) {
        return
      }
      showingKeyRef.current = null
      // A failed Show leaves the row in place with focus where it was.
      if (stillListed) {
        return
      }
      focusPendingRef.current = true
    }
    if (!focusPendingRef.current) {
      return
    }
    // Focus the user moved elsewhere (search, Close) is never pulled back into the list.
    if (!listOwnsFocus) {
      focusPendingRef.current = false
      return
    }
    if (!effectiveKey) {
      focusPendingRef.current = false
      onExitTop?.()
      return
    }
    const row = findRow(effectiveKey)
    if (row) {
      focusPendingRef.current = false
      row.focus()
    }
  })

  const moveTo = (index: number): void => {
    const nextIndex = Math.max(0, Math.min(items.length - 1, index))
    const next = items[nextIndex]
    if (!next) {
      return
    }
    focusPendingRef.current = true
    showingKeyRef.current = null
    setActive({ key: next.key, index: nextIndex })
    findRow(next.key)?.focus()
  }

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    const row =
      event.target instanceof HTMLElement
        ? event.target.closest<HTMLElement>('[data-row-key]')
        : null
    if (!row || event.target !== row) {
      return
    }
    const index = items.findIndex((item) => item.key === row.dataset.rowKey)
    const item = items[index]
    if (!item) {
      return
    }
    const steps: Record<string, number> = {
      ArrowDown: index + 1,
      ArrowUp: index - 1,
      PageDown: index + PAGE_STEP,
      PageUp: index - PAGE_STEP,
      Home: 0,
      End: items.length - 1
    }
    if (event.key in steps) {
      event.preventDefault()
      if (event.key === 'ArrowUp' && index === 0 && onExitTop) {
        onExitTop()
        return
      }
      moveTo(steps[event.key])
      return
    }
    if (item.kind === 'source') {
      if (event.key === ' ') {
        event.preventDefault()
        if (!disabled) {
          onToggle(item.source.row, item.source.visibility !== 'show')
        }
      } else if (
        event.key === 'Enter' ||
        event.key === 'ContextMenu' ||
        (event.shiftKey && event.key === 'F10')
      ) {
        event.preventDefault()
        setMenuKey(item.key)
      }
      return
    }
    if ((event.key === 'Enter' || event.key === ' ') && !disabled) {
      event.preventDefault()
      showingKeyRef.current = item.key
      onShow(item.worktree.path)
    }
  }

  const renderRow = (item: WorktreeVisibilityListItem): React.ReactNode => {
    const rowProps = {
      'data-row-key': item.key,
      tabIndex: item.key === effectiveKey ? 0 : -1,
      onFocus: (event: React.FocusEvent<HTMLDivElement>) => {
        if (event.target === event.currentTarget) {
          setActive({
            key: item.key,
            index: items.findIndex((candidate) => candidate.key === item.key)
          })
        }
      }
    }
    if (item.kind === 'source') {
      const { row } = item.source
      return (
        <WorktreeVisibilitySourceHeading
          key={item.key}
          source={item.source}
          rowProps={rowProps}
          menuOpen={menuKey === item.key}
          disabled={disabled}
          onMenuOpenChange={(open) => setMenuKey(open ? item.key : null)}
          onToggle={(enabled) => onToggle(row, enabled)}
          onUseGlobal={() => onUseGlobal(row)}
          onRemove={() => {
            if (row.kind === 'custom') {
              onRemove(row.source)
            }
          }}
          onOpenGlobalSettings={onOpenGlobalSettings}
        />
      )
    }
    return (
      <HiddenWorktreeRow
        key={item.key}
        worktree={item.worktree}
        detail={item.detail}
        rowProps={rowProps}
        busy={busyPath === item.worktree.path}
        disabled={disabled}
        showLabel={t('auto.components.sidebar.WorktreeVisibilityDialog.e64b81d3a9', 'Show')}
        showingLabel={t('auto.components.sidebar.WorktreeVisibilityDialog.2f80cd4b97', 'Showing…')}
        accessibleLabel={t(
          'auto.components.sidebar.HiddenWorktreeRecoveryList.showWorktree',
          'Show {{value0}} at {{value1}}',
          { value0: item.worktree.displayName, value1: item.worktree.path }
        )}
        onShow={() => onShow(item.worktree.path)}
      />
    )
  }

  return (
    <div ref={gridRef} role="grid" aria-rowcount={items.length} onKeyDown={handleKeyDown}>
      <VirtualizedList
        rows={items}
        getRowKey={getItemKey}
        renderRow={renderRow}
        scrollElement={scrollElement}
        estimateRowHeightPx={WORKTREE_ROW_HEIGHT_PX}
        activeRowKey={effectiveKey}
        revealActiveRowOnKeyChangeOnly
        stickyRowKeys={stickyKeys}
        stickyRowHeightPx={SOURCE_HEADING_HEIGHT_PX}
      />
    </div>
  )
}

function HiddenWorktreeRow({
  worktree,
  detail,
  rowProps,
  busy,
  disabled,
  showLabel,
  showingLabel,
  accessibleLabel,
  onShow
}: {
  worktree: DetectedWorktree
  detail: string
  rowProps: React.HTMLAttributes<HTMLDivElement> & { 'data-row-key': string; tabIndex: number }
  busy: boolean
  disabled: boolean
  showLabel: string
  showingLabel: string
  accessibleLabel: string
  onShow: () => void
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <div
          {...rowProps}
          role="row"
          aria-label={accessibleLabel}
          // Why scroll-mt: keyboard focus must not park a row under the pinned source heading.
          className="-mx-2 flex h-8 min-w-0 scroll-mt-10 items-center gap-2 rounded-md px-2 outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset"
        >
          <span role="gridcell" className="flex min-w-0 flex-1 items-center gap-3">
            <span
              className={
                detail
                  ? 'w-[44%] shrink-0 truncate text-[13px]'
                  : 'min-w-0 flex-1 truncate text-[13px]'
              }
            >
              {worktree.displayName}
            </span>
            {detail ? (
              <span className="flex min-w-0 flex-1 font-mono text-xs text-muted-foreground">
                <MiddleEllipsisLabel text={detail} />
              </span>
            ) : null}
          </span>
          <Button
            type="button"
            variant="ghost-muted"
            size="xs"
            tabIndex={-1}
            // Why a fixed width: "Showing…" must not shift the row; the label keeps the right edge.
            className="w-16 justify-end"
            disabled={disabled}
            aria-label={accessibleLabel}
            onClick={onShow}
          >
            {busy ? showingLabel : showLabel}
          </Button>
        </div>
      </TooltipTrigger>
      <TooltipContent side="bottom" align="start" sideOffset={2}>
        <span className="font-mono break-all">{worktree.path}</span>
      </TooltipContent>
    </Tooltip>
  )
}
