import React from 'react'
import { ChevronRight } from 'lucide-react'
import { FilePathCursorTooltip } from '@/components/file-actions/file-path-cursor-tooltip'
import { cn } from '@/lib/class-names'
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
  onArm,
  onCommit,
  trailing
}: {
  icon: React.ReactNode
  label: string
  detail: string
  description?: string
  armed: boolean
  current: boolean
  optionId: string | undefined
  /** Not-ready hosts are dormant, not errors — quiet them without disabling. */
  dimmed?: boolean
  disabled?: boolean
  keyboardFocusable?: boolean
  /** Opens a nested list, so it gets a trailing chevron. */
  submenu?: boolean
  /** Two-line row when labels clash and need inline disambiguation. */
  stacked?: boolean
  onArm: () => void
  onCommit: () => void
  trailing?: React.ReactNode
}): React.JSX.Element {
  const displayDetail = detail ? translateProjectOptionDetail(detail) : ''
  const showDetail = stacked && Boolean(displayDetail)
  const tooltipText =
    displayDetail && description && description !== displayDetail
      ? `${displayDetail} — ${description}`
      : displayDetail || description || ''

  const row = (
    <div
      role="option"
      id={optionId}
      aria-selected={armed}
      aria-disabled={disabled || undefined}
      aria-description={description || displayDetail || undefined}
      tabIndex={keyboardFocusable ? -1 : undefined}
      // option supports aria-haspopup but not aria-expanded.
      aria-haspopup={submenu ? 'menu' : undefined}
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
        armed && 'bg-accent text-accent-foreground',
        current && !armed && 'bg-accent/60'
      )}
    >
      <span
        className={cn('flex h-4 w-4 shrink-0 items-center justify-center', dimmed && 'opacity-60')}
      >
        {icon}
      </span>
      {showDetail ? (
        <span className={cn('flex min-w-0 flex-1 flex-col', dimmed && 'opacity-60')}>
          <span className={cn('truncate', current && 'font-medium')}>{label}</span>
          <ProjectOptionDetail
            detail={detail}
            className="text-[11px] leading-[15px] text-muted-foreground"
          />
        </span>
      ) : (
        <span
          className={cn(
            'min-w-0 flex-1 truncate',
            current && 'font-medium',
            dimmed && 'opacity-60'
          )}
        >
          {label}
        </span>
      )}
      {trailing}
      {submenu ? (
        <span className="flex shrink-0 items-center pl-1.5">
          <ChevronRight className="size-3.5 text-muted-foreground" />
        </span>
      ) : null}
    </div>
  )

  return tooltipText ? <FilePathCursorTooltip path={tooltipText}>{row}</FilePathCursorTooltip> : row
}
