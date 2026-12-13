import type React from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '../../../store/index'
import { SettingsRow, SettingsSegmentedControl } from '../form-controls/SettingsFormControls'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { getRightSidebarPlacementEntry } from './appearance-sidebar-search'

export function RightSidebarPlacementSetting({
  forceVisible
}: {
  forceVisible: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const placement = useAppStore((state) => state.rightSidebarPlacement)
  const entry = getRightSidebarPlacementEntry()
  return (
    <SearchableSetting {...entry} forceVisible={forceVisible}>
      <SettingsRow
        label={entry.title}
        description={entry.description}
        control={
          <SettingsSegmentedControl
            size="sm"
            ariaLabel={entry.title}
            value={placement}
            onChange={appStoreActions.setRightSidebarPlacement}
            options={[
              {
                value: 'auto',
                label: t('auto.components.settings.RightSidebarPlacementSetting.auto', 'Auto')
              },
              {
                value: 'right',
                label: t('auto.components.settings.RightSidebarPlacementSetting.right', 'Right')
              },
              {
                value: 'top',
                label: t('auto.components.settings.RightSidebarPlacementSetting.top', 'Top')
              }
            ]}
          />
        }
      />
    </SearchableSetting>
  )
}
