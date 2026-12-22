import { ImeInput } from '@/lib/text-input/ime/ime-text-field'
import React, { useCallback, useEffect, useRef } from 'react'
import { Eye, EyeOff, Filter, Search, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import {
  EXPLORER_QUERY_FIELD_CLASS,
  EXPLORER_QUERY_INPUT_CLASS
} from '../../file-explorer/panel/explorer-query-field-class'

export type SourceControlFileFilterProps = {
  filterQuery: string
  filterExpanded: boolean
  onFilterQueryChange: (value: string) => void
  onFilterExpandedChange: (expanded: boolean) => void
  excludePattern?: string
  excludeEnabled?: boolean
  onExcludePatternChange?: (value: string) => void
  onToggleExcludeEnabled?: () => void
  onClearExcludePattern?: () => void
}

export function useSourceControlFilterToggleFocus() {
  const toggle = useRef<HTMLButtonElement | null>(null)
  const restoreOnMount = useRef(false)
  const toggleRef = useCallback((node: HTMLButtonElement | null) => {
    toggle.current = node
    if (node && restoreOnMount.current) {
      restoreOnMount.current = false
      node.focus({ preventScroll: true })
    }
  }, [])
  const onCollapsed = useCallback(() => {
    // The folder card keeps its toggle mounted; the other headers remount theirs.
    if (toggle.current) {
      toggle.current.focus({ preventScroll: true })
    } else {
      restoreOnMount.current = true
    }
  }, [])
  return { toggleRef, onCollapsed }
}

export function SourceControlFilterToggle({
  filterQuery,
  filterExpanded,
  onFilterExpandedChange,
  excludePattern = '',
  excludeEnabled = true,
  embedded,
  className,
  ref
}: Pick<
  SourceControlFileFilterProps,
  'filterQuery' | 'filterExpanded' | 'onFilterExpandedChange' | 'excludePattern' | 'excludeEnabled'
> & {
  /** A folder card's header button toggles the filter row instead of only opening it. */
  embedded: boolean
  className?: string
  ref?: React.Ref<HTMLButtonElement>
}): React.JSX.Element {
  const t = useTranslate()
  const normalizedFilter = filterQuery.trim()
  const normalizedExclude = excludeEnabled ? excludePattern.trim() : ''
  const isFilterActive = Boolean(normalizedFilter || normalizedExclude)
  const title =
    normalizedFilter && normalizedExclude
      ? t(
          'auto.components.right.sidebar.SourceControl.filterAndExcludeSummary',
          'Filter: {{value0}} · Hide: {{value1}}',
          { value0: filterQuery, value1: excludePattern }
        )
      : normalizedFilter
        ? t('auto.components.right.sidebar.SourceControl.c8e4a1f902', 'Filter: {{value0}}', {
            value0: filterQuery
          })
        : normalizedExclude
          ? t('auto.components.right.sidebar.SourceControl.excludeSummary', 'Hide: {{value0}}', {
              value0: excludePattern
            })
          : t('auto.components.right.sidebar.SourceControl.b3c8f1a902', 'Filter files by name')
  return (
    <button
      ref={ref}
      type="button"
      data-testid="source-control-filter-toggle"
      className={cn(
        'relative inline-flex shrink-0 items-center justify-center rounded-sm text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50',
        className ?? (embedded ? 'size-6' : 'size-7'),
        (isFilterActive || (embedded && filterExpanded)) && 'bg-muted text-foreground'
      )}
      onClick={() => onFilterExpandedChange(embedded ? !filterExpanded : true)}
      aria-label={title}
      title={title}
      aria-expanded={embedded ? filterExpanded : false}
    >
      <Search className="size-3.5" />
      {isFilterActive ? (
        <span className="absolute right-0.5 top-0.5 size-1.5 rounded-full bg-foreground" />
      ) : null}
    </button>
  )
}

/** The expanded filter controls: include/glob filter input + persistent exclude/hide glob input. */
export function SourceControlFilterRow({
  filterQuery,
  filterExpanded,
  onFilterQueryChange,
  onFilterExpandedChange,
  excludePattern = '',
  excludeEnabled = true,
  onExcludePatternChange,
  onToggleExcludeEnabled,
  onClearExcludePattern,
  onCollapsed
}: SourceControlFileFilterProps & {
  /** Runs after Escape or the clear button closes the row, e.g. to return focus to the toggle. */
  onCollapsed?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const filterInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!filterExpanded) {
      return
    }
    filterInputRef.current?.focus()
    filterInputRef.current?.select()
  }, [filterExpanded])

  const collapse = useCallback(() => {
    onFilterExpandedChange(false)
    onCollapsed?.()
  }, [onCollapsed, onFilterExpandedChange])

  const clearAndCollapse = useCallback(() => {
    onFilterQueryChange('')
    collapse()
  }, [collapse, onFilterQueryChange])

  const placeholder = t('auto.components.right.sidebar.SourceControl.c35baf2f1e', 'Filter files…')
  const clearLabel = t(
    'auto.components.right.sidebar.SourceControl.d4f8c2a901',
    'Clear and close filter'
  )
  const excludePlaceholder = t(
    'auto.components.right.sidebar.SourceControl.excludePlaceholder',
    'Hide files (**/generated/**, **test.go)…'
  )
  const hasExclude = Boolean(excludePattern.trim())
  const toggleExcludeLabel = excludeEnabled
    ? t('auto.components.right.sidebar.SourceControl.pauseExclude', 'Temporarily show hidden files')
    : t('auto.components.right.sidebar.SourceControl.resumeExclude', 'Re-apply hide rules')
  const clearExcludeLabel = t(
    'auto.components.right.sidebar.SourceControl.clearExclude',
    'Clear hide rules'
  )

  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1">
      <div className={cn('min-w-0 flex-1', EXPLORER_QUERY_FIELD_CLASS)}>
        <Search className="size-3 shrink-0 text-muted-foreground/80" />
        <ImeInput
          ref={filterInputRef}
          data-testid="source-control-filter-input"
          type="text"
          value={filterQuery}
          onChange={(event) => onFilterQueryChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault()
              collapse()
            }
          }}
          placeholder={placeholder}
          className={EXPLORER_QUERY_INPUT_CLASS}
          aria-label={placeholder}
          spellCheck={false}
        />
        <Button
          type="button"
          variant="muted-field-icon"
          size="icon-xs"
          className="shrink-0"
          aria-label={clearLabel}
          title={clearLabel}
          onClick={clearAndCollapse}
        >
          <X className="size-3" />
        </Button>
      </div>

      {onExcludePatternChange ? (
        <div className={cn('min-w-0 flex-1', EXPLORER_QUERY_FIELD_CLASS)}>
          <EyeOff
            className={cn(
              'size-3 shrink-0',
              hasExclude && excludeEnabled ? 'text-foreground' : 'text-muted-foreground/80'
            )}
          />
          <ImeInput
            data-testid="source-control-exclude-input"
            type="text"
            value={excludePattern}
            onChange={(event) => onExcludePatternChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault()
                collapse()
              }
            }}
            placeholder={excludePlaceholder}
            className={cn(
              EXPLORER_QUERY_INPUT_CLASS,
              hasExclude && !excludeEnabled && 'text-muted-foreground line-through'
            )}
            aria-label={excludePlaceholder}
            spellCheck={false}
          />
          {hasExclude && onToggleExcludeEnabled ? (
            <Button
              type="button"
              variant="muted-field-icon"
              size="icon-xs"
              className="shrink-0"
              aria-label={toggleExcludeLabel}
              title={toggleExcludeLabel}
              aria-pressed={!excludeEnabled}
              onClick={onToggleExcludeEnabled}
            >
              {excludeEnabled ? <Eye className="size-3" /> : <EyeOff className="size-3" />}
            </Button>
          ) : null}
          {hasExclude && onClearExcludePattern ? (
            <Button
              type="button"
              variant="muted-field-icon"
              size="icon-xs"
              className="shrink-0"
              aria-label={clearExcludeLabel}
              title={clearExcludeLabel}
              onClick={onClearExcludePattern}
            >
              <X className="size-3" />
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

/** Compact status bar shown when include or persistent hide rules are filtering or paused. */
export function SourceControlActiveFilterStrip({
  filterActive,
  hasQuery,
  hasExcludePattern,
  excludeEnabled,
  visibleCount,
  totalCount,
  hiddenCount,
  filterExpanded,
  onExpand,
  onClearQuery,
  onToggleExcludeEnabled,
  onClearExcludePattern
}: {
  filterActive: boolean
  hasQuery: boolean
  hasExcludePattern: boolean
  excludeEnabled: boolean
  visibleCount: number
  totalCount: number
  hiddenCount: number
  filterExpanded: boolean
  onExpand: () => void
  onClearQuery: () => void
  onToggleExcludeEnabled: () => void
  onClearExcludePattern: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const isPausedOnly = !filterActive && hasExcludePattern && !excludeEnabled
  if (totalCount === 0 || (!filterActive && !isPausedOnly)) {
    return null
  }

  const summary = isPausedOnly
    ? t('auto.components.right.sidebar.SourceControl.excludePaused', 'Hide rules paused')
    : hiddenCount > 0
      ? t(
          'auto.components.right.sidebar.SourceControl.filterStatusHidden',
          '{{visible}}/{{total}} · {{hidden}} hidden',
          { visible: visibleCount, total: totalCount, hidden: hiddenCount }
        )
      : t(
          'auto.components.right.sidebar.SourceControl.filterStatusShowingAll',
          '{{visible}}/{{total}} shown',
          { visible: visibleCount, total: totalCount }
        )

  const editTitle = t(
    'auto.components.right.sidebar.SourceControl.editFileFilter',
    'Edit file filter rules'
  )

  return (
    <div
      data-testid="source-control-filter-status"
      className="flex min-w-0 items-center gap-1.5 border-b border-border/60 px-3 py-1 text-2xs text-muted-foreground"
    >
      <button
        type="button"
        className={cn(
          'inline-flex min-w-0 items-center gap-1 rounded-sm text-left outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50',
          !filterExpanded && 'hover:text-foreground'
        )}
        onClick={onExpand}
        title={editTitle}
      >
        <Filter className="size-3 shrink-0" />
        <span className="truncate tabular-nums">{summary}</span>
      </button>
      <div className="ml-auto flex shrink-0 items-center gap-0.5">
        {hasExcludePattern ? (
          <Button
            type="button"
            variant="ghost-muted"
            size="xs-compact"
            onClick={onToggleExcludeEnabled}
          >
            {excludeEnabled
              ? t('auto.components.right.sidebar.SourceControl.showHiddenShort', 'Show hidden')
              : t('auto.components.right.sidebar.SourceControl.reapplyHideShort', 'Hide')}
          </Button>
        ) : null}
        {hasQuery ? (
          <Button type="button" variant="ghost-muted" size="xs-compact" onClick={onClearQuery}>
            {t('auto.components.right.sidebar.SourceControl.clearFilterShort', 'Clear')}
          </Button>
        ) : hasExcludePattern ? (
          <Button
            type="button"
            variant="muted-field-icon"
            size="icon-xs"
            aria-label={t(
              'auto.components.right.sidebar.SourceControl.clearExclude',
              'Clear hide rules'
            )}
            title={t(
              'auto.components.right.sidebar.SourceControl.clearExclude',
              'Clear hide rules'
            )}
            onClick={onClearExcludePattern}
          >
            <X className="size-3" />
          </Button>
        ) : null}
      </div>
    </div>
  )
}
