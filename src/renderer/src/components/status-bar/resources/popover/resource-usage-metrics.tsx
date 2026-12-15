import React from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import type {
  AppMemory,
  UsageValues
} from '../../../../../../shared/diagnostics/process-stats-types'
import type { Metric } from '../workspace-attribution/resource-usage-merge-types'

export const METRIC_COLUMNS_CLS = 'flex items-center gap-2 shrink-0 tabular-nums'
export const CPU_COLUMN_CLS = 'w-10 text-right'
export const MEM_COLUMN_CLS = 'w-14 text-right'
// Why: rows sit in the list's 4px inset, so their 8px padding puts content 12px from the popover edges.
export const RESOURCE_ROW_CLS =
  'group/row relative flex h-7 min-w-0 shrink-0 items-center gap-2 rounded-md px-2 text-xs transition-colors hover:bg-accent'
// Why: a 4px scrollbar lives in the list's 4px end gutter, so rows keep the same right edge whether or not it scrolls.
export const RESOURCE_LIST_CLS = 'resource-list-scrollbar overflow-y-auto py-1 pl-1'
const INDENT_PX = 18

/** A row's leading cell: indent, a 12px icon column, then the label. A child's icon sits under its parent's label. */
export function ResourceRowLead({
  level,
  icon,
  children
}: {
  level: number
  icon?: React.ReactNode
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div
      className="flex min-w-0 flex-1 items-center gap-1.5"
      style={level > 0 ? { paddingInlineStart: level * INDENT_PX } : undefined}
    >
      <span className="flex size-3 shrink-0 items-center justify-center text-muted-foreground">
        {icon}
      </span>
      {children}
    </div>
  )
}

export function formatMemoryCompact(bytes: number, style: 'usage' | 'capacity' = 'usage'): string {
  const mb = Math.round(bytes / (1024 * 1024))
  if (mb < 1024) {
    return `${mb} MB`
  }
  const gb = bytes / (1024 * 1024 * 1024)
  if (style === 'capacity') {
    return `${Number(gb.toFixed(1))} GB`
  }
  return gb < 99.95 ? `${gb.toFixed(1)} GB` : `${Math.round(gb)} GB`
}

// Why: ps %cpu is a smoothed average, so decimals would be false precision.
export function formatCpu(percent: number): string {
  if (!Number.isFinite(percent)) {
    return '—'
  }
  if (percent <= 0) {
    return '0%'
  }
  return percent < 0.5 ? '<1%' : `${Math.round(percent)}%`
}

/**
 * CPU and memory cells. `action` (kill/delete) replaces the CPU value on hover or focus, so no row
 * reserves a trailing gutter. `secondary` mutes memory on chat/terminal rows.
 */
export function MetricPair({
  cpu,
  memory,
  action,
  secondary = false
}: {
  cpu: Metric
  memory: Metric
  action?: React.ReactNode
  secondary?: boolean
}): React.JSX.Element {
  const cpuMuted = cpu === null || !(cpu > 0)
  return (
    <div className={METRIC_COLUMNS_CLS}>
      <span
        className={cn(
          'relative',
          CPU_COLUMN_CLS,
          cpuMuted ? 'text-muted-foreground' : 'text-foreground'
        )}
      >
        <span
          className={cn(action && 'group-hover/row:invisible group-focus-within/row:invisible')}
        >
          {cpu === null ? '—' : formatCpu(cpu)}
        </span>
        {action && (
          // Why: CPU stays readable on every device; the action takes its cell only while the row is hovered or focused.
          <span className="pointer-events-none absolute inset-y-0 right-0 flex items-center justify-end opacity-0 group-hover/row:pointer-events-auto group-hover/row:opacity-100 group-focus-within/row:pointer-events-auto group-focus-within/row:opacity-100">
            {action}
          </span>
        )}
      </span>
      <span
        className={cn(
          MEM_COLUMN_CLS,
          memory === null || secondary ? 'text-muted-foreground' : 'text-foreground'
        )}
      >
        {memory === null ? '—' : formatMemoryCompact(memory)}
      </span>
    </div>
  )
}

/** The kill/delete icon button shown over a row's CPU cell. */
export const ROW_ACTION_BUTTON_CLS =
  'inline-flex size-5 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-background hover:text-destructive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-muted-foreground'

function AppSubRow({ label, values }: { label: string; values: UsageValues }): React.JSX.Element {
  return (
    <div className={RESOURCE_ROW_CLS}>
      <ResourceRowLead level={1}>
        <span className="min-w-0 flex-1 truncate" title={label}>
          {label}
        </span>
      </ResourceRowLead>
      <MetricPair cpu={values.cpu} memory={values.memory} />
    </div>
  )
}

export function AppSection({
  app,
  isCollapsed,
  onToggle
}: {
  app: AppMemory
  isCollapsed: boolean
  onToggle: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      <div className={cn(RESOURCE_ROW_CLS, 'cursor-pointer')} onClick={onToggle}>
        <ResourceRowLead
          level={0}
          icon={
            <button
              type="button"
              className="-m-1 flex p-1"
              aria-label={
                isCollapsed
                  ? t(
                      'auto.components.status.bar.ResourceUsageStatusSegment.e419d27083',
                      'Expand Orca'
                    )
                  : t(
                      'auto.components.status.bar.ResourceUsageStatusSegment.53dd5560ae',
                      'Collapse Orca'
                    )
              }
              aria-expanded={!isCollapsed}
            >
              {isCollapsed ? (
                <ChevronRight className="size-3" />
              ) : (
                <ChevronDown className="size-3" />
              )}
            </button>
          }
        >
          <span className="min-w-0 flex-1 truncate font-medium">
            {t('auto.components.status.bar.ResourceUsageStatusSegment.288a4dd177', 'Orca')}
          </span>
        </ResourceRowLead>
        <MetricPair cpu={app.cpu} memory={app.memory} />
      </div>
      {!isCollapsed && (
        <>
          <AppSubRow
            label={t('auto.components.status.bar.ResourceUsageStatusSegment.81cd37af99', 'Main')}
            values={app.main}
          />
          <AppSubRow
            label={t(
              'auto.components.status.bar.ResourceUsageStatusSegment.d406915b78',
              'Renderer'
            )}
            values={app.renderer}
          />
          {(app.other.cpu > 0 || app.other.memory > 0) && (
            <AppSubRow
              label={t('auto.components.status.bar.ResourceUsageStatusSegment.0f9e50eb07', 'Other')}
              values={app.other}
            />
          )}
        </>
      )}
    </>
  )
}
