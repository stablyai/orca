import React, { Suspense, useRef, useState } from 'react'
import { MoreHorizontal } from 'lucide-react'
import type {
  ActivityBarPosition,
  ActiveRightSidebarTab
} from '../../../../../shared/ui-chrome/ui-chrome-types'
import type { CheckStatus as CoarseCheckStatus } from '../../../../../shared/github/pull-requests/pull-request-types'
type CheckStatus = CoarseCheckStatus | 'cancelled'
import { cn } from '@/lib/class-names'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { RIGHT_SIDEBAR_HEADER_NO_DRAG_CLASS_NAME } from '../layout/right-sidebar-titlebar-drag-regions'
import { DropdownMenu, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { keepPaneFocusPressProps } from '@/lib/overlay-interaction/focus-keeping-press'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { useLatchedOpen } from '@/app-shell/root-surfaces/use-latched-open'
import { activityItemAriaLabel, activityItemTooltip } from './activity-bar-item-names'
import {
  useHostButtonMotion,
  type HostButtonMotionEffects
} from '@/components/motion/use-host-button-motion'

const LazyTopActivityOverflowMenuContent = lazyWithRetry(
  () =>
    import('./top-activity-overflow-menu-content').then((module) => ({
      default: module.TopActivityOverflowMenuContent
    })),
  { reloadKey: 'top-activity-overflow-menu-content' }
)

export type ActivityBarItem = {
  id: ActiveRightSidebarTab
  pluginKey?: string
  icon: React.ComponentType<{ size?: number; className?: string }>
  title: string
  accessibleTitle?: string
  shortcut: string
  /** When true, hidden for non-git (folder-mode) repos. */
  gitOnly?: boolean
  /** When true, shown only for folder workspaces. */
  folderOnly?: boolean
  /** When true, shown only for workspaces on an SSH host or a paired server. */
  remoteHostOnly?: boolean
  /** When true, shown on a bot's page, and for a chat whose workers it lists. */
  botOnly?: boolean
  /** When true, shown only on a bot's page. */
  botPageOnly?: boolean
  /** When true, also shown on a bot's page, which hides every other panel. */
  onBotPage?: boolean
  /** Host-owned health indicator; plugin content cannot style this chrome. */
  statusIndicator?: CheckStatus
  /** Something new inside, such as a bot's new Up next suggestions; shown while the tab isn't open. */
  count?: number
  /** What the count means, for its label; "{{count}} new" when absent. */
  countLabel?: string
  /** In the top bar, a pill with its icon, title and count (shown even while open), as on a bot's page. */
  labeledTab?: boolean
}

export const ACTIVITY_BAR_STATUS_DOT_COLOR: Record<CheckStatus, string> = {
  success: 'bg-emerald-500',
  failure: 'bg-rose-500',
  pending: 'bg-amber-500',
  neutral: 'bg-muted-foreground',
  cancelled: 'bg-muted-foreground'
}

export function openKeyboardContextMenu(event: React.KeyboardEvent<HTMLElement>): void {
  if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) {
    return
  }
  event.preventDefault()
  const rect = event.currentTarget.getBoundingClientRect()
  event.currentTarget.dispatchEvent(
    new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      clientX: rect.left,
      clientY: rect.bottom
    })
  )
}

export function TopActivityOverflowMenu({
  items,
  activeTab,
  onSelect,
  checksStatus,
  arrangementItems,
  activityBarPosition,
  onChangeActivityBarPosition,
  isBotPage,
  stripItemIds
}: {
  arrangementItems: ActivityBarItem[]
  activityBarPosition: ActivityBarPosition
  onChangeActivityBarPosition: (position: ActivityBarPosition) => void
  isBotPage?: boolean
  stripItemIds?: ReadonlySet<string>
  items: ActivityBarItem[]
  activeTab: ActiveRightSidebarTab
  onSelect: (tab: ActiveRightSidebarTab, fromKeyboard: boolean) => void
  checksStatus?: CheckStatus | null
}): React.JSX.Element {
  const t = useTranslate()
  const triggerRef = useRef<HTMLButtonElement>(null)
  const focusBeforeOpenRef = useRef<Element | null>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const hasOpenedMenu = useLatchedOpen(menuOpen)
  const holdsActiveTab = items.some((item) => item.id === activeTab)
  // A steady green "all checks passed" is not a flag; failing or running checks are.
  const hiddenChecksStatus =
    checksStatus &&
    checksStatus !== 'neutral' &&
    checksStatus !== 'success' &&
    items.some((item) => item.id === 'checks')
      ? checksStatus
      : null
  const hiddenItemStatus = items.some((item) => item.statusIndicator === 'failure')
    ? 'failure'
    : hiddenChecksStatus
  const moreTabsLabel = t(
    'auto.components.right.sidebar.activity.bar.buttons.1fd284e931',
    'More sidebar tabs'
  )

  return (
    <DropdownMenu
      open={menuOpen}
      onOpenChange={(open) => {
        if (open) {
          focusBeforeOpenRef.current = document.activeElement
        }
        setMenuOpen(open)
      }}
    >
      <DropdownMenuTrigger asChild>
        <button
          ref={triggerRef}
          type="button"
          {...keepPaneFocusPressProps}
          data-activity-overflow-trigger=""
          data-holds-active-tab={holdsActiveTab ? '' : undefined}
          className={cn(
            'relative flex h-[36px] w-8 shrink-0 items-center justify-center transition-colors hover:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
            holdsActiveTab ? 'text-foreground' : 'text-muted-foreground/60',
            RIGHT_SIDEBAR_HEADER_NO_DRAG_CLASS_NAME
          )}
          aria-label={
            hiddenItemStatus === 'failure'
              ? `${moreTabsLabel} — ${t('auto.components.right.sidebar.activityBar.error', 'Error')}`
              : hiddenItemStatus === 'cancelled'
                ? `${moreTabsLabel} — ${t('auto.components.editor.CheckRunDetailsPanel.91a4c7e2b0', 'Cancelled')}`
                : moreTabsLabel
          }
        >
          <MoreHorizontal size={16} />
          {hiddenItemStatus && (
            <div
              className={cn(
                'absolute top-[8px] right-[4px] size-[7px] rounded-full ring-1 ring-[var(--activity-bar-surface,var(--app-canvas))]',
                ACTIVITY_BAR_STATUS_DOT_COLOR[hiddenItemStatus]
              )}
            />
          )}
        </button>
      </DropdownMenuTrigger>
      {hasOpenedMenu ? (
        <Suspense fallback={null}>
          <LazyTopActivityOverflowMenuContent
            items={items}
            activeTab={activeTab}
            onSelect={onSelect}
            checksStatus={checksStatus}
            arrangementItems={arrangementItems}
            activityBarPosition={activityBarPosition}
            onChangeActivityBarPosition={onChangeActivityBarPosition}
            isBotPage={isBotPage}
            stripItemIds={stripItemIds}
            triggerRef={triggerRef}
            focusBeforeOpenRef={focusBeforeOpenRef}
          />
        </Suspense>
      ) : null}
    </DropdownMenu>
  )
}

function ActivityCount({ count }: { count: number }): React.JSX.Element {
  return (
    <span
      aria-hidden="true"
      className="flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-foreground px-1 text-3xs font-semibold leading-none text-background tabular-nums"
    >
      {count}
    </span>
  )
}

export function ActivityBarButton({
  item,
  active,
  onClick,
  layout,
  statusIndicator,
  compact = false,
  showIndicator = false,
  motionEffects,
  dragging = false,
  buttonProps
}: {
  item: ActivityBarItem
  active: boolean
  onClick: (fromKeyboard: boolean) => void
  layout: 'top' | 'side'
  statusIndicator?: CheckStatus | null
  /** A labeled tab that isn't open shows its icon alone, for a bar too narrow for every title. */
  compact?: boolean
  /** Painted selected pill is handled by the bar's sliding indicator instead. */
  showIndicator?: boolean
  /** Host-run press/hover feedback from the selected plugin motion preset. */
  motionEffects?: HostButtonMotionEffects
  /** dnd-kit is moving this button; its translate must not be replaced by press feedback. */
  dragging?: boolean
  buttonProps?: React.ComponentPropsWithRef<'button'>
}): React.JSX.Element {
  const t = useTranslate()
  const motionHandlers = useHostButtonMotion(motionEffects, { dragging })
  const [tooltipOpen, setTooltipOpen] = React.useState(false)
  React.useEffect(() => {
    const close = (): void => setTooltipOpen(false)
    document.addEventListener('contextmenu', close)
    return () => document.removeEventListener('contextmenu', close)
  }, [])
  const Icon = item.icon
  const isTop = layout === 'top'
  const effectiveStatus = item.statusIndicator ?? statusIndicator
  const isPill = isTop && item.labeledTab === true
  const showLabel = isPill && (active || !compact)
  const hasIndicator = showIndicator && isTop
  const indicatorTarget = active && hasIndicator

  const button = (
    <button
      {...buttonProps}
      type="button"
      onKeyDown={(event) => {
        buttonProps?.onKeyDown?.(event)
        openKeyboardContextMenu(event)
      }}
      className={cn(
        'relative flex items-center justify-center transition-colors',
        RIGHT_SIDEBAR_HEADER_NO_DRAG_CLASS_NAME,
        isPill
          ? cn(
              'h-7 rounded-md text-xs font-medium focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring forced-colors:focus-visible:outline-solid! forced-colors:focus-visible:outline-2! forced-colors:focus-visible:outline-offset-1! forced-colors:focus-visible:outline-[Highlight]!',
              showLabel ? 'min-w-0 shrink gap-1.5 px-2' : 'w-7 shrink-0',
              active
                ? cn(
                    !hasIndicator && 'bg-pill-active-bg',
                    'text-tab-active-foreground forced-colors:outline-solid forced-colors:outline-2 forced-colors:-outline-offset-2 forced-colors:outline-[Highlight]'
                  )
                : 'bg-pill-bg text-tab-inactive-foreground hover:bg-pill-hover-bg hover:text-tab-active-foreground'
            )
          : cn(
              // The hit area keeps the strip's full size; the selected pill inside it matches a selected tab.
              'group shrink-0 focus-visible:outline-none',
              isTop ? 'h-[36px] w-9' : 'w-10 h-10',
              active
                ? 'text-tab-active-foreground'
                : 'text-tab-inactive-foreground hover:text-tab-active-foreground'
            )
      )}
      // Enter and Space fire click with detail 0.
      onClick={(event) => onClick(event.detail === 0)}
      onPointerDown={(event) => {
        buttonProps?.onPointerDown?.(event)
        motionHandlers.onPointerDown(event)
      }}
      onPointerUp={(event) => {
        buttonProps?.onPointerUp?.(event)
        motionHandlers.onPointerUp(event)
      }}
      onPointerCancel={(event) => {
        buttonProps?.onPointerCancel?.(event)
        motionHandlers.onPointerCancel(event)
      }}
      onPointerEnter={(event) => {
        buttonProps?.onPointerEnter?.(event)
        motionHandlers.onPointerEnter(event)
      }}
      onPointerLeave={(event) => {
        buttonProps?.onPointerLeave?.(event)
        motionHandlers.onPointerLeave(event)
      }}
      {...keepPaneFocusPressProps}
      data-workspace-board-dismiss=""
      data-activity-plugin-key={item.pluginKey}
      data-motion-anchor={showLabel && indicatorTarget ? '' : undefined}
      aria-label={activityItemAriaLabel(item, effectiveStatus, t)}
      aria-current={active ? 'page' : undefined}
      data-activity-item-id={item.id}
    >
      {showLabel ? (
        <span
          data-motion-visual-layer=""
          className="flex min-w-0 items-center justify-center gap-1.5"
        >
          <Icon size={14} className="shrink-0" />
          <span className="min-w-0 truncate">{item.title}</span>
          {item.count ? <ActivityCount count={item.count} /> : null}
        </span>
      ) : isPill ? (
        <span data-motion-visual-layer="" className="flex items-center justify-center">
          <Icon size={14} />
        </span>
      ) : (
        <span
          data-motion-visual-layer=""
          data-motion-anchor={indicatorTarget ? '' : undefined}
          className={cn(
            'flex size-7 items-center justify-center rounded-md border border-transparent transition-colors group-focus-visible:ring-1 group-focus-visible:ring-ring forced-colors:group-focus-visible:outline-solid! forced-colors:group-focus-visible:outline-2! forced-colors:group-focus-visible:outline-offset-1! forced-colors:group-focus-visible:outline-[Highlight]!',
            active
              ? cn(
                  !hasIndicator && 'bg-pill-active-bg',
                  'forced-colors:border-[Highlight] forced-colors:outline-solid forced-colors:outline-2 forced-colors:-outline-offset-2 forced-colors:outline-[Highlight]'
                )
              : 'bg-pill-bg group-hover:bg-pill-hover-bg'
          )}
        >
          <Icon size={isTop ? 14 : 18} />
        </span>
      )}

      {effectiveStatus && effectiveStatus !== 'neutral' && (
        <div
          className={cn(
            'absolute rounded-full size-[7px] ring-1',
            // Ring the surface under the dot: the selected pill, else the strip.
            active ? 'ring-pill-active-bg' : 'ring-[var(--activity-bar-surface,var(--app-canvas))]',
            isPill
              ? 'top-0.5 right-0.5'
              : isTop
                ? 'top-[8px] right-[5px]'
                : 'top-[7px] right-[7px]',
            ACTIVITY_BAR_STATUS_DOT_COLOR[effectiveStatus]
          )}
        />
      )}

      {item.count && !active && !showLabel ? (
        <span
          aria-hidden="true"
          className={cn(
            'absolute flex h-3.5 min-w-3.5 items-center justify-center rounded-full border border-border bg-background px-0.5 text-3xs leading-none text-foreground tabular-nums',
            // Inside the pill's height and 2px gap, so the badge never depends on the strip's clip.
            isPill ? '-right-0.5 top-0' : 'right-0.5 top-1.5'
          )}
        >
          {item.count}
        </span>
      ) : null}
    </button>
  )

  // A visible title names the tab; only icon-only tabs need a tooltip.
  if (showLabel) {
    return button
  }
  return (
    <Tooltip open={tooltipOpen} onOpenChange={setTooltipOpen}>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      <TooltipContent side={isTop ? 'bottom' : 'left'} sideOffset={6}>
        {activityItemTooltip(item)}
      </TooltipContent>
    </Tooltip>
  )
}
