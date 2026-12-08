import React from 'react'
import { Check, ChevronRight } from 'lucide-react'
import { FilePathCursorTooltip } from '@/components/file-actions/file-path-cursor-tooltip'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { ProjectOptionDetail } from '../project-selection/ProjectComboboxRow'
import { translateProjectOptionDetail } from '../project-selection/project-combobox-localized-copy'
import { COMBOBOX_MENU_ROW } from '../type-ahead/type-ahead-combobox-styles'

/** Match the project picker: single-line 36px menu rows with secondary detail in a cursor tooltip. */
export function RunTargetRow({
  icon,
  label,
  detail,
  description,
  armed,
  current,
  optionId,
  dimmed = false,
  disabled = false,
  keyboardFocusable = false,
  submenu = false,
  stacked = false,
  labelBadge,
  detailNode,
  armedInSubmenu = false,
  busy = false,
  onArm,
  onCommit,
  trailing,
  wrapDetail = false
}: {
  icon: React.ReactNode
  label: string
  detail: string
  /** What Enter does when the row's inline action isn't a Tab stop of its own. */
  description?: string
  armed: boolean
  current: boolean
  /** Stable per row, so `aria-activedescendant` changes as the arm moves. */
  optionId: string | undefined
  /** Not-ready hosts are dormant, not errors — quiet them without disabling. */
  dimmed?: boolean
  /** Can't be picked (e.g. a member blocked by billing); announced and quieted, still arm-able. */
  disabled?: boolean
  keyboardFocusable?: boolean
  /** Opens a nested list, so it gets a trailing chevron. */
  submenu?: boolean
  /** Two-line row when labels clash and need inline disambiguation. */
  stacked?: boolean
  onArm: () => void
  onCommit: () => void
  trailing?: React.ReactNode
  /** A small badge beside the label. */
  labelBadge?: React.ReactNode
  /** Rich detail (e.g. Orca Cloud's state) shown as a second line instead of `detail`. */
  detailNode?: React.ReactNode
  /** A pick on this row is waiting (e.g. on billing). */
  busy?: boolean
  /** Keyboard focus moved into this row's submenu: keep a lighter fill so the path stays visible. */
  armedInSubmenu?: boolean
  /** Two-line rows: the label stays whole and the detail wraps (an error reason is never cut). */
  wrapDetail?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const displayDetail = detail ? translateProjectOptionDetail(detail) : ''
  const showDetail = Boolean(detailNode) || (stacked && Boolean(displayDetail))
  const tooltipText =
    displayDetail && description && description !== displayDetail
      ? `${displayDetail} — ${description}`
      : displayDetail || description || ''
  const quiet = (dimmed || disabled) && 'opacity-60'

  const row = (
    <div
      role="option"
      id={optionId}
      aria-selected={armed}
      aria-disabled={disabled || undefined}
      aria-busy={busy || undefined}
      aria-description={description || displayDetail || undefined}
      tabIndex={keyboardFocusable ? -1 : undefined}
      // option supports aria-haspopup but not aria-expanded; submenus are listboxes.
      aria-haspopup={submenu ? 'listbox' : undefined}
      data-armed={armed || undefined}
      data-current={current ? 'true' : undefined}
      onMouseDown={(event) => event.preventDefault()}
      onMouseMove={onArm}
      onFocus={keyboardFocusable ? onArm : undefined}
      onKeyDown={
        keyboardFocusable
          ? (event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault()
                event.stopPropagation()
                onCommit()
              }
            }
          : undefined
      }
      onClick={onCommit}
      className={cn(
        COMBOBOX_MENU_ROW,
        showDetail && 'items-start',
        armed &&
          (armedInSubmenu
            ? // A faint fill plus an inset ring keeps the path distinct from the armed child (dark mode too).
              'bg-accent/30 ring-1 ring-inset ring-border'
            : 'bg-accent text-accent-foreground')
      )}
    >
      <span className={cn('flex h-4 w-4 shrink-0 items-center justify-center', quiet)}>{icon}</span>
      {showDetail ? (
        <span className={cn('flex min-w-0 flex-1 flex-col', quiet)}>
          <span className="flex min-w-0 items-center gap-1.5">
            <span
              className={cn(
                wrapDetail ? 'whitespace-nowrap' : 'truncate',
                current && 'font-medium'
              )}
            >
              {label}
            </span>
            {labelBadge}
          </span>
          {detailNode ? (
            <span
              className={cn(
                !wrapDetail && 'truncate',
                'text-[11px] leading-[15px] text-muted-foreground'
              )}
            >
              {detailNode}
            </span>
          ) : (
            <ProjectOptionDetail
              detail={detail}
              className="text-[11px] leading-[15px] text-muted-foreground"
            />
          )}
        </span>
      ) : (
        <span className={cn('flex min-w-0 flex-1 items-center gap-1.5', quiet)}>
          <span className={cn('min-w-0 truncate', current && 'font-medium')}>{label}</span>
          {labelBadge}
        </span>
      )}
      {trailing}
      {/* The committed row gets a check, not a second fill, so only the armed row is shaded. */}
      {current ? (
        <span className="flex shrink-0 items-center self-center pl-1.5">
          <Check aria-hidden className="size-3.5 text-muted-foreground" />
          {/* aria-selected follows the arm, so the committed choice is announced in its name. */}
          <span className="sr-only">
            {t('auto.components.new.workspace.RunTargetCombobox.currentSuffix', '(current)')}
          </span>
        </span>
      ) : null}
      {submenu ? (
        <span className="flex shrink-0 items-center self-center pl-1.5">
          <ChevronRight className="size-3.5 text-muted-foreground" />
        </span>
      ) : null}
    </div>
  )

  return tooltipText ? <FilePathCursorTooltip path={tooltipText}>{row}</FilePathCursorTooltip> : row
}
