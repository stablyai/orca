import React from 'react'
import { Settings } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { SettingsTooltipLabel } from '@/components/sidebar/chrome/SidebarSettingsHelpMenu'
import {
  APP_RAIL_ICON_SIZE,
  APP_RAIL_ICON_STROKE_WIDTH,
  AppRailButton,
  RailItem
} from './AppRailButton'

/** Dedicated Settings button pinned directly above the account button on the app rail. */
export function SettingsRailButton({
  active,
  tabStop,
  onClick
}: {
  active: boolean
  tabStop: boolean
  onClick: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const label = t('auto.components.sidebar.SidebarSettingsHelpMenu.a428c25998', 'Settings')
  return (
    <RailItem tooltip={<SettingsTooltipLabel />}>
      <AppRailButton
        itemId="settings"
        icon={
          <Settings
            size={APP_RAIL_ICON_SIZE}
            strokeWidth={APP_RAIL_ICON_STROKE_WIDTH}
            aria-hidden
          />
        }
        label={label}
        active={active}
        tabStop={tabStop}
        onClick={onClick}
      />
    </RailItem>
  )
}
