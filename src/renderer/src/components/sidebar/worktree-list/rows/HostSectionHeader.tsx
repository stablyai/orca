import React from 'react'
import { AlertTriangle, ChevronDown, Loader2, Server, ServerOff } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { translateHostDisplayLabel } from '../../../../runtime/hosts/display/execution-host-label'
import type { HostHeaderRow } from '../../../../../../shared/sidebar-list/hosts/host-section-rows'
import { HostSectionHeaderMenu } from './HostSectionHeaderMenu'
import { stopRepoHeaderMenuEvent } from './header-event-guards'
import { getHostHeaderDetail } from './host-header-detail'
import { getVmStateLabel, VmStateIcon } from '../../workspace-card/surface/WorktreeCardVmStateBadge'

function SectionMetricsBadge({ count }: { count: number }): React.JSX.Element {
  const t = useTranslate()
  const totalLabel = t(
    'auto.components.sidebar.HostSectionHeader.workspaceCount',
    '{{count}} workspaces',
    { count, defaultValue_one: '{{count}} workspace' }
  )

  return (
    <span
      className="inline-flex h-4 shrink-0 overflow-hidden rounded-full bg-worktree-sidebar-accent/80 text-3xs font-medium leading-none tabular-nums text-muted-foreground/90"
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
    return <Loader2 className="size-3 shrink-0 animate-spin text-muted-foreground" />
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
          <span className="absolute -right-1 -bottom-1 inline-flex size-2.5 items-center justify-center rounded-full bg-worktree-sidebar ring-1 ring-worktree-sidebar transition-colors motion-reduce:transition-none group-hover/host-header:bg-worktree-sidebar-accent group-hover/host-header:ring-worktree-sidebar-accent">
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
  return (
    <div className="px-1 pt-1">
      {/* Why: flat section row anchors the host icon at x=8 (center 15px) above the 15px host spine. */}
      <div
        role="button"
        tabIndex={0}
        data-host-header-drag-id={row.hostId}
        aria-expanded={!row.collapsed}
        className={cn(
          'group/host-header relative flex h-8 w-full cursor-pointer items-center gap-1.5 rounded-md pl-1 pr-1.5 text-left transition-colors motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-worktree-sidebar-ring',
          onDragPointerDown && 'select-none',
          isBlocked
            ? 'bg-destructive/10 ring-1 ring-inset ring-destructive/25 hover:bg-destructive/15'
            : isDisconnected || isSuspended
              ? 'bg-transparent text-muted-foreground hover:bg-worktree-sidebar-accent/70'
              : 'bg-transparent hover:bg-worktree-sidebar-accent',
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
          {row.vmState ? (
            <VmHostIcon state={row.vmState} muted={isSuspended} />
          ) : isDisconnected ? (
            <ServerOff className="size-3.5 shrink-0 text-muted-foreground/75" />
          ) : (
            <Server className="size-3.5 shrink-0 text-muted-foreground" />
          )}
        </span>
        {/* Why: keep health status after the label so connection state never shifts the host title column. */}
        <div
          className={cn(
            'flex min-w-0 flex-1 items-center gap-1.5',
            row.collapsed && 'can-hover:pr-5'
          )}
        >
          <span
            className={cn(
              'min-w-0 truncate text-xs font-semibold leading-4',
              isDisconnected || isSuspended ? 'text-muted-foreground' : 'text-foreground'
            )}
          >
            {translateHostDisplayLabel(row)}
          </span>
          {detail ? (
            <span
              className={cn(
                'min-w-0 shrink-[2] truncate text-3xs leading-3.5',
                detail.isWarning ? 'text-destructive' : 'text-muted-foreground/70'
              )}
            >
              {detail.text}
            </span>
          ) : null}
          {row.vmState ? null : <HostHeaderHealthIcon health={row.health} />}
          <SectionMetricsBadge count={row.count} />
        </div>
        {/* Why: match ProjectHeaderActions by overlaying hover-only controls so idle labels use the full row width. */}
        <div
          className={cn(
            'flex shrink-0 items-center gap-0.5',
            'can-hover:absolute can-hover:right-1 can-hover:top-1/2 can-hover:z-10 can-hover:-translate-y-1/2',
            'can-hover:rounded-md can-hover:pl-1.5',
            row.collapsed
              ? cn(
                  'can-hover:bg-transparent',
                  isBlocked
                    ? 'can-hover:group-hover/host-header:bg-destructive/15 can-hover:group-focus-within/host-header:bg-destructive/15 can-hover:has-[button[aria-expanded=true]]:bg-destructive/15'
                    : 'can-hover:group-hover/host-header:bg-worktree-sidebar-accent can-hover:group-focus-within/host-header:bg-worktree-sidebar-accent can-hover:has-[button[aria-expanded=true]]:bg-worktree-sidebar-accent'
                )
              : cn(
                  isBlocked
                    ? 'can-hover:bg-destructive/15'
                    : 'can-hover:bg-worktree-sidebar-accent',
                  'can-hover:pointer-events-none can-hover:opacity-0 can-hover:transition-opacity motion-reduce:transition-none',
                  'can-hover:group-hover/host-header:pointer-events-auto can-hover:group-hover/host-header:opacity-100',
                  'can-hover:group-focus-within/host-header:pointer-events-auto can-hover:group-focus-within/host-header:opacity-100',
                  'can-hover:has-[button[aria-expanded=true]]:pointer-events-auto can-hover:has-[button[aria-expanded=true]]:opacity-100'
                )
          )}
        >
          <div className="flex size-4 shrink-0 items-center justify-center text-muted-foreground/60">
            <ChevronDown
              className={cn(
                'size-3.5 transition-transform motion-reduce:transition-none',
                row.collapsed && '-rotate-90'
              )}
            />
          </div>
          {/* Why: menu and dialog portals still bubble React events here; keep them from toggling or dragging the row. */}
          <span
            data-host-header-action=""
            className={cn(
              'flex shrink-0 items-center',
              row.collapsed &&
                'can-hover:hidden can-hover:group-hover/host-header:flex can-hover:group-focus-within/host-header:flex can-hover:has-[button[aria-expanded=true]]:flex'
            )}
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
    </div>
  )
}
