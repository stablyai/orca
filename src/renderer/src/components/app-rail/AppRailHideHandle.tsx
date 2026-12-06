import React from 'react'
import { ChevronLeft, Pin } from 'lucide-react'
import { useAppStore } from '@/store/index'
import { useTranslate } from '@/i18n/use-translate'
import { trackAppRailAutoHideToggled } from './app-rail-telemetry'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

/**
 * A slim pill on the midpoint of the rail's right edge, shown while the rail is hovered; with the pointer anywhere
 * in the middle of the edge it widens into a tab with a chevron (or a pin on a peeking rail). On the docked rail it hides the rail (auto-hide on); on a peeking rail it pins it back
 * into its column. Outside the toolbar, so it never takes a rail slot or a roving stop.
 */
export function AppRailHideHandle({ autoHide }: { autoHide: boolean }): React.JSX.Element {
  const t = useTranslate()
  const label = autoHide ? t('appRail.keepOpen', 'Keep rail open') : t('appRail.hide', 'Hide rail')
  const Icon = autoHide ? Pin : ChevronLeft
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={label}
          // Pointer-only: the rail stays one tab stop, and keyboard users have the same toggle in Customize / More.
          tabIndex={-1}
          data-app-rail-hide-handle=""
          // The button is a tall invisible hit zone centered on the edge, so the whole middle of the edge turns the
          // pill into the tab, not just the 5px pill. It only takes the pointer while the rail is hovered, so it never
          // blocks clicks on the list beside the rail.
          className="group/grab pointer-events-none absolute top-1/2 -right-[7px] z-50 flex h-24 w-[14px] -translate-y-1/2 items-center justify-center outline-none group-hover/rail:pointer-events-auto"
          onClick={() => {
            trackAppRailAutoHideToggled(!autoHide, 'hide_handle')
            void useAppStore.getState().updateSettings({ appRailAutoHide: !autoHide })
          }}
        >
          <span
            aria-hidden
            className="flex h-10 w-[5px] shrink-0 items-center justify-center overflow-hidden rounded-full bg-muted-foreground/25 text-muted-foreground opacity-0 transition-all duration-200 ease-[cubic-bezier(0.32,0.72,0,1)] group-hover/rail:opacity-100 group-hover/grab:w-[18px] group-hover/grab:bg-worktree-sidebar group-hover/grab:text-foreground group-hover/grab:shadow-sm group-hover/grab:ring-1 group-hover/grab:ring-worktree-sidebar-border motion-reduce:transition-none"
          >
            <Icon
              size={12}
              strokeWidth={2}
              className="shrink-0 opacity-0 transition-opacity group-hover/grab:opacity-100 motion-reduce:transition-none"
            />
          </span>
        </button>
      </TooltipTrigger>
      <TooltipContent side="right" sideOffset={6}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}
