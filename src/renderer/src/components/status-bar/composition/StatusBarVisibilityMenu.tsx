import React from 'react'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { isAppRailOn } from '@/components/app-rail/app-rail-layout'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import { StatusBarPluginsMenuItem } from './StatusBarPluginsMenuItem'
import { canWatchGeminiAppUsage } from '../usage/use-gemini-app-usage'
import { statusBarVisibilityItems } from './status-bar-visibility-items'
import type { StatusBarController } from './use-status-bar-controller'

export function StatusBarVisibilityMenu({
  controller
}: {
  controller: StatusBarController
}): React.JSX.Element {
  const t = useTranslate()
  const {
    detectedAgentIds,
    disabledTuiAgents,
    menuOpen,
    menuPoint,
    ownerUsage,
    recordFeatureInteraction,
    setMenuOpen,
    statusBarItems,
    toggleStatusBarItem
  } = controller
  const pairedWebClient = isPairedWebClientWindow()
  const canReadGeminiApp = !ownerUsage.remoteOwner && !pairedWebClient && canWatchGeminiAppUsage()
  // Plugins moved here from its status bar icon; with the app rail on it lives on the rail instead.
  const showPlugins =
    !useAppStoreFields(['settings', 'appRailIntroStage'], isAppRailOn) && !pairedWebClient

  return (
    <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen} modal={false}>
      <DropdownMenuTrigger asChild>
        <button
          aria-hidden
          tabIndex={-1}
          className="pointer-events-none absolute size-px opacity-0"
          style={{ left: menuPoint.x, top: menuPoint.y }}
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent className="min-w-0 w-fit" sideOffset={0} align="start">
        {statusBarVisibilityItems(
          t,
          detectedAgentIds,
          ownerUsage.rateLimits,
          disabledTuiAgents,
          canReadGeminiApp
        ).map(({ id, icon, label, feature }) => (
          <DropdownMenuCheckboxItem
            key={id}
            checked={statusBarItems.includes(id)}
            onCheckedChange={() => {
              if (feature) {
                recordFeatureInteraction(feature)
              }
              toggleStatusBarItem(id)
            }}
          >
            {icon}
            {label}
          </DropdownMenuCheckboxItem>
        ))}
        {showPlugins ? (
          <>
            <DropdownMenuSeparator />
            <StatusBarPluginsMenuItem />
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
