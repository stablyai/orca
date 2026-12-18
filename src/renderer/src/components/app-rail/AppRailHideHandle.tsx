import { appStoreActions } from '@/store/actions'
import React from 'react'
import { ChevronLeft, Pin } from 'lucide-react'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { cn } from '@/lib/class-names'
import { selectAppRailHideTourStepActive } from './intro/app-rail-intro-tour'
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
  // The intro tour points at this handle, so it shows as if hovered while that step is up.
  const tourShowing = useAppStoreFields(
    ['activeContextualTourId', 'activeContextualTourStepIndex'],
    selectAppRailHideTourStepActive
  )
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={label}
          // Pointer-only: the rail stays one tab stop, and keyboard users have the same toggle in Customize / More.
          tabIndex={-1}
          data-app-rail-hide-handle=""
          data-contextual-tour-target="app-rail-hide-handle"
          // Keep the tall hit zone inside the rail; only the pointer-transparent pill overhangs the edge.
          className={cn(
            'group/grab pointer-events-none absolute top-1/2 right-0 z-50 flex h-24 w-[14px] -translate-y-1/2 items-center justify-center outline-none group-hover/rail:pointer-events-auto',
            tourShowing && 'pointer-events-auto'
          )}
          onClick={() => {
            trackAppRailAutoHideToggled(!autoHide, 'hide_handle')
            appStoreActions.updateAppRailPreferences({ appRailAutoHide: !autoHide })
          }}
        >
          <span
            aria-hidden
            className={cn(
              'pointer-events-none absolute left-full flex h-10 w-[5px] -translate-x-1/2 shrink-0 items-center justify-center overflow-hidden rounded-full bg-muted-foreground/25 text-muted-foreground opacity-0 transition-all duration-200 ease-[cubic-bezier(0.32,0.72,0,1)] group-hover/rail:opacity-100 group-hover/grab:w-[18px] group-hover/grab:bg-worktree-sidebar group-hover/grab:text-foreground group-hover/grab:shadow-sm group-hover/grab:ring-1 group-hover/grab:ring-worktree-sidebar-border motion-reduce:transition-none',
              tourShowing &&
                'w-[18px] bg-worktree-sidebar text-foreground opacity-100 shadow-sm ring-1 ring-worktree-sidebar-border'
            )}
          >
            <Icon
              size={12}
              strokeWidth={2}
              className={cn(
                'shrink-0 opacity-0 transition-opacity group-hover/grab:opacity-100 motion-reduce:transition-none',
                tourShowing && 'opacity-100'
              )}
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
