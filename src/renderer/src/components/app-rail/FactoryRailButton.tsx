import { Factory } from 'lucide-react'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import {
  APP_RAIL_ICON_SIZE,
  APP_RAIL_ICON_STROKE_WIDTH,
  AppRailButton,
  RailItem
} from './AppRailButton'
import { navigateFromRail } from './app-rail-navigation'

export function FactoryRailButton({ tabStop }: { tabStop: boolean }): React.JSX.Element {
  const t = useTranslate()
  const active = useAppStoreKey('activeView', (activeView) => activeView === 'factory')
  const label = t('app.factoryPage.title', 'Factory')
  return (
    <RailItem tooltip={label}>
      <AppRailButton
        itemId="factory"
        icon={
          <Factory size={APP_RAIL_ICON_SIZE} strokeWidth={APP_RAIL_ICON_STROKE_WIDTH} aria-hidden />
        }
        label={label}
        active={active}
        tabStop={tabStop}
        onClick={() => navigateFromRail(appStoreActions.openFactoryPage)}
      />
    </RailItem>
  )
}
