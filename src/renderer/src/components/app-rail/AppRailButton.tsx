import React from 'react'
import { isWebsitePageKey, type WebsitePageKey } from '#shared/browser/pinned-websites'
import { cn } from '@/lib/class-names'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

export const APP_RAIL_ITEM_ATTRIBUTE = 'data-app-rail-item'

export const APP_RAIL_ICON_SIZE = 15
export const APP_RAIL_ICON_STROKE_WIDTH = 1.75

const APP_RAIL_ITEM_IDS = [
  'workspaces',
  'activity',
  'tasks',
  'automations',
  'artifacts',
  'skills',
  'plugins',
  'mobile',
  'customize',
  'more',
  'workspaceBoard',
  'revealCurrent',
  'account'
] as const
/** Plugin pages and pinned websites use their page key. */
export type AppRailItemId = (typeof APP_RAIL_ITEM_IDS)[number] | `plugin:${string}` | WebsitePageKey

export function isAppRailItemId(value: unknown): value is AppRailItemId {
  return (
    APP_RAIL_ITEM_IDS.some((id) => id === value) ||
    (typeof value === 'string' && (value.startsWith('plugin:') || isWebsitePageKey(value)))
  )
}

type AppRailButtonProps = Omit<React.ComponentProps<'button'>, 'id'> & {
  itemId: AppRailItemId
  icon: React.ReactNode
  label: string
  active?: boolean
  /** Set for toggle buttons (e.g. Workspace board): styles like active but reads as pressed, not the current page. */
  pressed?: boolean
  /** False drops the tile's fill so the icon carries its own hover/active feedback (the account avatar). */
  tile?: boolean
  tabStop: boolean
}

export function AppRailButton({
  itemId,
  icon,
  label,
  active: activePage = false,
  pressed,
  tile = true,
  tabStop,
  className,
  ...props
}: AppRailButtonProps): React.JSX.Element {
  const active = activePage || pressed === true
  return (
    <button
      type="button"
      {...props}
      {...{ [APP_RAIL_ITEM_ATTRIBUTE]: itemId }}
      tabIndex={tabStop ? 0 : -1}
      aria-label={label}
      aria-current={activePage ? 'page' : undefined}
      aria-pressed={pressed}
      className={cn(
        'flex size-7 shrink-0 items-center justify-center rounded-md outline-none transition-colors focus-visible:ring-2 focus-visible:ring-muted-foreground focus-visible:ring-offset-1 focus-visible:ring-offset-worktree-sidebar [&>svg]:transition-opacity',
        // Why svg opacity, not an alpha color: per-stroke alpha brightens where strokes overlap.
        active
          ? 'text-foreground'
          : 'text-muted-foreground data-[state=open]:text-foreground [&>svg]:opacity-80 hover:[&>svg]:opacity-100 data-[state=open]:[&>svg]:opacity-100 forced-colors:[&>svg]:opacity-100',
        tile &&
          (active
            ? 'bg-worktree-sidebar-foreground/10'
            : 'hover:bg-worktree-sidebar-foreground/6 data-[state=open]:bg-worktree-sidebar-foreground/10'),
        className
      )}
    >
      {icon}
    </button>
  )
}

/** Tooltip to the right of a rail button; it also shows on keyboard focus. */
export function RailItem({
  tooltip,
  children
}: {
  tooltip: React.ReactNode
  children: React.ReactElement
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side="right" sideOffset={6}>
        <span className="flex items-center gap-1.5">{tooltip}</span>
      </TooltipContent>
    </Tooltip>
  )
}
