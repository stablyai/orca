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
import { statusBarVisibilityItems } from './status-bar-visibility-items'
import { ProviderIcon } from '../usage/provider-usage-labels'
import { getUsageRowProviderName } from '../usage/usage-chip-title'
import { isPluginUsageProviderId } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { isPluginUsageProviderHiddenInStatusBar } from '#shared/status-bar/status-bar-plugin-usage-visibility'
import type { StatusBarController } from './use-status-bar-controller'

export function StatusBarVisibilityMenu({
  controller
}: {
  controller: StatusBarController
}): React.JSX.Element {
  const t = useTranslate()
  const {
    detectedAgentIds,
    hiddenStatusBarPluginUsageProviders,
    menuOpen,
    menuPoint,
    ownerUsage,
    pluginUsageProviders,
    recordFeatureInteraction,
    setMenuOpen,
    statusBarItems,
    toggleStatusBarItem,
    toggleStatusBarPluginUsageProvider
  } = controller
  const keepMenuOpenOnSelect = (event: Event): void => {
    event.preventDefault()
  }
  // Plugins moved here from its status bar icon; with the app rail on it lives on the rail instead.
  const showPlugins =
    !useAppStoreFields(['settings', 'appRailIntroStage'], isAppRailOn) && !isPairedWebClientWindow()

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
        {statusBarVisibilityItems(t, detectedAgentIds, ownerUsage.rateLimits).map(
          ({ id, icon, label, feature }) => (
            <DropdownMenuCheckboxItem
              key={id}
              checked={statusBarItems.includes(id)}
              onSelect={keepMenuOpenOnSelect}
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
          )
        )}
        {pluginUsageProviders.map((entry) => {
          const providerId = entry.rateLimits.provider
          if (!isPluginUsageProviderId(providerId)) {
            return null
          }
          const displayName = getUsageRowProviderName(entry.rateLimits)
          return (
            <DropdownMenuCheckboxItem
              key={providerId}
              data-status-bar-provider={providerId}
              checked={
                !isPluginUsageProviderHiddenInStatusBar(
                  providerId,
                  hiddenStatusBarPluginUsageProviders
                )
              }
              onSelect={keepMenuOpenOnSelect}
              onCheckedChange={() => {
                recordFeatureInteraction('usage-tracking')
                toggleStatusBarPluginUsageProvider(providerId)
              }}
            >
              <ProviderIcon
                provider={providerId}
                pluginIcon={entry.rateLimits.pluginProvider?.icon}
                size={14}
              />
              {t('auto.components.status.bar.StatusBar.pluginUsageMenu', '{{provider}} Usage', {
                provider: displayName
              })}
            </DropdownMenuCheckboxItem>
          )
        })}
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
