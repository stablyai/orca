import type React from 'react'

import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { SettingsRow, SettingsSegmentedControl } from '../form-controls/SettingsFormControls'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { getRightSidebarStateEntry } from './appearance-right-sidebar-search'

/** Opt-in per-workspace memory for the right sidebar's open state, tab, and width. */
export function AppearanceRightSidebarStateSetting({
  forceVisible = false
}: {
  forceVisible?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const entry = getRightSidebarStateEntry(t)
  const enabled = useAppStoreKey('rightSidebarStatePerWorkspace')

  return (
    <SearchableSetting {...entry} forceVisible={forceVisible}>
      <SettingsRow
        label={t(
          'auto.components.settings.AppearancePane.rightSidebarStatePerWorkspace.title',
          'Right sidebar per workspace'
        )}
        description={t(
          'auto.components.settings.AppearancePane.rightSidebarStatePerWorkspace.description',
          "Remember each workspace's right sidebar open state, tab, and width."
        )}
        control={
          <SettingsSegmentedControl
            value={enabled ? 'perWorkspace' : 'same'}
            onChange={(value) =>
              appStoreActions.setRightSidebarStatePerWorkspace(value === 'perWorkspace')
            }
            ariaLabel={entry.title}
            options={[
              {
                value: 'same',
                label: t(
                  'auto.components.settings.AppearancePane.rightSidebarStatePerWorkspace.sameEverywhere',
                  'Same everywhere'
                )
              },
              {
                value: 'perWorkspace',
                label: t(
                  'auto.components.settings.AppearancePane.rightSidebarStatePerWorkspace.rememberPerWorkspace',
                  'Remember per workspace'
                )
              }
            ]}
          />
        }
      />
    </SearchableSetting>
  )
}
