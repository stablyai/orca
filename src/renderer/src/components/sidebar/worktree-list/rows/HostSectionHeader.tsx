import React from 'react'
import { AlertTriangle, ChevronDown, Server, ServerOff } from 'lucide-react'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { translateHostDisplayLabel } from '../../../../runtime/hosts/display/execution-host-label'
import type { HostHeaderRow } from '../../../../../../shared/sidebar-list/hosts/host-section-rows'
import { HostSectionHeaderMenu } from './HostSectionHeaderMenu'
import { stopRepoHeaderMenuEvent } from './header-event-guards'
import { getHostHeaderDetail } from './host-header-detail'
import { getVmStateLabel, VmStateIcon } from '../../workspace-card/surface/WorktreeCardVmStateBadge'
import { HostSidebarIcon } from '../../host-lifecycle/HostSidebarIcon'

function SectionMetricsBadge({ count }: { count: number }): React.JSX.Element {
  const t = useTranslate()
  const totalLabel = t(
    'auto.components.sidebar.HostSectionHeader.workspaceCount',
    '{{count}} workspaces',
    { count, defaultValue_one: '{{count}} workspace' }
  )

  return (
    <span
      className="inline-flex h-4 shrink-0 overflow-hidden rounded-full border border-worktree-sidebar-border bg-worktree-sidebar-accent text-[9px] font-medium leading-none text-muted-foreground/90"
      aria-label={totalLabel}
    >
      <Tooltip>
        <TooltipTrigger asChild>
          <span className="inline-flex h-full min-w-4 items-center justify-center px-1.5">
            {count}
          </span>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={6}>
          {totalLabel}
        </TooltipContent>
      </Tooltip>
    </span>
  )
}

function HostHeaderHealthIcon({
  health
}: {
  health: HostHeaderRow['health']
}): React.JSX.Element | null {
  // Why: only surface states needing attention; healthy is the silent default.
  if (health === 'connecting') {
    return (
      <span className="inline-flex shrink-0 text-muted-foreground">
        <LoadingSpinner className="size-3" />
      </span>
    )
  }
  if (health === 'blocked' || health === 'error') {
    return <AlertTriangle className="size-3 shrink-0 text-destructive" />
  }
  return null
}

/** A VM host's server glyph with its lifecycle as a corner badge, like an avatar's status dot. */
function VmHostIcon({
  state,
  muted
}: {
  state: NonNullable<HostHeaderRow['vmState']>
  muted: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const label = getVmStateLabel(state, t)
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          className="relative inline-flex size-3.5 shrink-0"
          data-host-header-vm-state={state}
          aria-label={label}
          role="img"
        >
          <Server
            className={cn('size-3.5', muted ? 'text-muted-foreground/80' : 'text-muted-foreground')}
          />
          {/* The ring in the sidebar color cuts the badge out of the glyph so it reads at 8px. */}
          <span className="absolute -right-1 -bottom-1 inline-flex size-2.5 items-center justify-center rounded-full bg-worktree-sidebar ring-1 ring-worktree-sidebar">
            <VmStateIcon state={state} sizeClassName="size-2" />
          </span>
        </span>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={6}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}

export function HostSectionHeader({
  row,
  onToggle,
  onDragPointerDown,
  dragging
}: {
  row: HostHeaderRow
  onToggle: () => void
  onDragPointerDown?: (event: React.PointerEvent<HTMLElement>) => void
  dragging?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const isBlocked = row.health === 'blocked'
  const isDisconnected = row.health === 'disconnected'
  // A suspended VM is asleep on purpose: muted like disconnected, but never an error.
  const isSuspended = row.health === 'suspended'
  const detail = getHostHeaderDetail(row, t)
  const appearance = row.sidebarAppearance
  const iconOnly = appearance?.displayMode === 'icon-only'
  const nameOnly = appearance?.displayMode === 'name-only'
  const useSelectedIcon = appearance?.displayMode === 'icon-label' || iconOnly
  const displayLabel = translateHostDisplayLabel(row)
  return (
    <div className="px-2 pt-1">
      {/* Why: outlined card + server glyph marks hosts as machines, not mere groups. */}
      <div
        role="button"
        tabIndex={0}
        data-host-header-drag-id={row.hostId}
        aria-expanded={!row.collapsed}
        aria-label={iconOnly ? displayLabel : undefined}
        className={cn(
          'group/host-header flex h-8 w-full cursor-pointer items-center gap-2 rounded-md border px-2 text-left transition-all',
          onDragPointerDown && 'select-none',
          isBlocked
            ? 'border-destructive/40 bg-destructive/10'
            : isDisconnected || isSuspended
              ? 'border-worktree-sidebar-border/70 bg-worktree-sidebar-accent/35 text-muted-foreground'
              : 'border-worktree-sidebar-border bg-worktree-sidebar-accent/70',
          dragging && 'pointer-events-none opacity-0'
        )}
        onPointerDown={(event) => {
          if (event.target instanceof Element && event.target.closest('[data-host-drag-handle]')) {
            onDragPointerDown?.(event)
          }
        }}
        onClick={onToggle}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            onToggle()
          }
        }}
      >
        <span
          data-host-drag-handle=""
          className={cn(
            'inline-flex shrink-0',
            onDragPointerDown && 'cursor-grab active:cursor-grabbing'
          )}
        >
          {nameOnly ? null : useSelectedIcon && appearance ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <span className="inline-flex size-3.5 shrink-0 items-center justify-center">
                  <HostSidebarIcon
                    name={appearance.icon}
                    className="size-3.5 text-muted-foreground"
                  />
                </span>
              </TooltipTrigger>
              <TooltipContent side="bottom" sideOffset={6}>
                {displayLabel}
              </TooltipContent>
            </Tooltip>
          ) : row.vmState ? (
            <VmHostIcon state={row.vmState} muted={isSuspended} />
          ) : isDisconnected ? (
            <ServerOff className="size-3.5 shrink-0 text-muted-foreground opacity-80 forced-colors:opacity-100" />
          ) : (
            <Server className="size-3.5 shrink-0 text-muted-foreground" />
          )}
        </span>
        {row.vmState ? null : <HostHeaderHealthIcon health={row.health} />}
        {/* Why: badge hugs the label (like repo headers) instead of floating by the hover controls. */}
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          {!iconOnly ? (
            <span
              className={cn(
                'min-w-0 truncate text-[12px] font-semibold leading-4',
                isDisconnected || isSuspended ? 'text-muted-foreground' : 'text-foreground'
              )}
            >
              {displayLabel}
            </span>
          ) : null}
          {detail ? (
            <span
              className={cn(
                'shrink-0 truncate text-[10px] leading-3.5',
                detail.isWarning ? 'text-destructive' : 'text-muted-foreground/70'
              )}
            >
              {detail.text}
            </span>
          ) : null}
          <SectionMetricsBadge count={row.count} />
        </div>
        <div className="flex size-4 shrink-0 items-center justify-center text-muted-foreground/60 can-hover:opacity-0 transition-opacity group-hover/host-header:opacity-100">
          <ChevronDown
            className={cn('size-3.5 transition-transform', row.collapsed && '-rotate-90')}
          />
        </div>
        {/* Why: menu and dialog portals still bubble React events here; keep them from toggling or dragging the row. */}
        <span
          data-host-header-action=""
          className="flex shrink-0 items-center"
          onPointerDown={stopRepoHeaderMenuEvent}
          onMouseDown={stopRepoHeaderMenuEvent}
          onPointerUp={stopRepoHeaderMenuEvent}
          onMouseUp={stopRepoHeaderMenuEvent}
          onClick={stopRepoHeaderMenuEvent}
          onKeyDown={stopRepoHeaderMenuEvent}
        >
          <HostSectionHeaderMenu row={row} />
        </span>
      </div>
    </div>
  )
}
