import React, { useId, useRef, useState } from 'react'
import { Settings } from 'lucide-react'
import { useAppStore } from '@/store/index'
import { useTranslate } from '@/i18n/use-translate'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { DropdownMenu, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { SettingsTooltipLabel } from '@/components/sidebar/chrome/SidebarSettingsHelpMenu'
import type {
  HelpMenuController,
  SetupMilestones
} from '@/components/sidebar/chrome/help-menu-controller'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { useLatchedOpen } from '@/app-shell/root-surfaces/use-latched-open'
import { APP_RAIL_ICON_SIZE, APP_RAIL_ICON_STROKE_WIDTH, AppRailButton } from './AppRailButton'

const LazyAppRailMenuContent = lazyWithRetry(
  () =>
    import('./AppRailMenuContent').then((module) => ({
      default: module.AppRailMenuContent
    })),
  { reloadKey: 'app-rail-menu-content' }
)

/**
 * The rail's one bottom button: one flat menu with Milestones, Settings, and every Help row.
 * It never folds into More.
 */
export function AppRailMenu({
  help,
  milestones,
  settingsActive,
  onOpenSettings,
  tabStop
}: {
  /** The rail's one Help owner; its dialog is rendered by the rail, not here. */
  help: HelpMenuController
  /** Unfinished core setup (done/total), or null once it's done or unknown. */
  milestones: SetupMilestones | null
  settingsActive: boolean
  onOpenSettings: () => void
  tabStop: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const setupDescriptionId = useId()
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const viewAtOpenRef = useRef<string | null>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const hasOpenedMenu = useLatchedOpen(menuOpen)

  const settingsLabel = t('auto.components.sidebar.SidebarSettingsHelpMenu.a428c25998', 'Settings')

  return (
    <>
      <DropdownMenu
        modal={false}
        open={menuOpen}
        onOpenChange={(open) => {
          if (open) {
            viewAtOpenRef.current = useAppStore.getState().activeView
          }
          setMenuOpen(open)
          help.handleMenuOpenChange(open)
        }}
      >
        <Tooltip>
          <TooltipTrigger asChild>
            <DropdownMenuTrigger asChild>
              <AppRailButton
                ref={triggerRef}
                itemId="account"
                label={settingsLabel}
                // Setup progress shows as the menu's Milestones row; screen readers also hear it on the button.
                aria-describedby={milestones ? setupDescriptionId : undefined}
                active={settingsActive}
                tile
                tabStop={tabStop}
                icon={
                  <Settings
                    size={APP_RAIL_ICON_SIZE}
                    strokeWidth={APP_RAIL_ICON_STROKE_WIDTH}
                    aria-hidden
                  />
                }
              />
            </DropdownMenuTrigger>
          </TooltipTrigger>
          <TooltipContent side="right" sideOffset={6}>
            <SettingsTooltipLabel />
          </TooltipContent>
        </Tooltip>
        {hasOpenedMenu ? (
          <React.Suspense fallback={null}>
            <LazyAppRailMenuContent
              help={help}
              milestones={milestones}
              settingsActive={settingsActive}
              settingsLabel={settingsLabel}
              onOpenSettings={onOpenSettings}
              triggerRef={triggerRef}
              viewAtOpenRef={viewAtOpenRef}
            />
          </React.Suspense>
        ) : null}
      </DropdownMenu>
      {milestones ? (
        <span id={setupDescriptionId} className="sr-only">
          {t(
            'auto.components.setup.guide.SetupGuideProgressRing.dac3a4724a',
            '{{value0}} of {{value1}} setup steps complete',
            { value0: milestones.done, value1: milestones.total }
          )}
        </span>
      ) : null}
    </>
  )
}
