import type React from 'react'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { LeftSidebarAppearanceMode } from '../../../../../shared/ui-chrome/ui-chrome-types'
import {
  DEFAULT_LEFT_SIDEBAR_TINT_COLOR,
  DEFAULT_LEFT_SIDEBAR_TINT_OPACITY,
  MAX_LEFT_SIDEBAR_TINT_OPACITY
} from '../../../../../shared/sidebar-list/appearance/left-sidebar-appearance'
import { useTranslate } from '@/i18n/use-translate'
import {
  ColorField,
  NumberField,
  SettingsRow,
  SettingsSegmentedControl
} from '../form-controls/SettingsFormControls'

type LeftSidebarAppearanceSettingProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
}

export function LeftSidebarAppearanceSetting({
  settings,
  updateSettings
}: LeftSidebarAppearanceSettingProps): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="space-y-2">
      <SettingsRow
        alignTop
        label={t(
          'auto.components.settings.AppearancePane.leftSidebarAppearance.fcc653abee',
          'Sidebar appearance'
        )}
        description={t(
          'auto.components.settings.AppearancePane.leftSidebarAppearance.tintDescription',
          'To follow terminal colors, choose Match Terminal for the light or dark theme.'
        )}
        control={
          <SettingsSegmentedControl<LeftSidebarAppearanceMode>
            size="sm"
            value={settings.leftSidebarAppearanceMode === 'tinted' ? 'tinted' : 'default'}
            onChange={(leftSidebarAppearanceMode) => updateSettings({ leftSidebarAppearanceMode })}
            ariaLabel={t(
              'auto.components.settings.AppearancePane.leftSidebarAppearance.fcc653abee',
              'Sidebar appearance'
            )}
            options={[
              {
                value: 'default',
                label: t(
                  'auto.components.settings.AppearancePane.leftSidebarAppearance.default',
                  'Default'
                )
              },
              {
                value: 'tinted',
                label: t(
                  'auto.components.settings.AppearancePane.leftSidebarAppearance.tinted',
                  'Tinted'
                )
              }
            ]}
          />
        }
      />
      {settings.leftSidebarAppearanceMode === 'tinted' ? (
        <div className="space-y-2">
          <ColorField
            label={t(
              'auto.components.settings.AppearancePane.leftSidebarAppearance.ba1d9a0607',
              'Sidebar tint'
            )}
            description={t(
              'auto.components.settings.AppearancePane.leftSidebarAppearance.tintColorDescription',
              'Color added to the sidebar background.'
            )}
            value={settings.leftSidebarTintColor ?? DEFAULT_LEFT_SIDEBAR_TINT_COLOR}
            fallback={DEFAULT_LEFT_SIDEBAR_TINT_COLOR}
            onChange={(leftSidebarTintColor) => updateSettings({ leftSidebarTintColor })}
          />
          <NumberField
            label={t(
              'auto.components.settings.AppearancePane.leftSidebarAppearance.df205a675e',
              'Tint strength'
            )}
            description={t(
              'auto.components.settings.AppearancePane.leftSidebarAppearance.tintOpacityDescription',
              'Adjust the sidebar tint intensity.'
            )}
            value={settings.leftSidebarTintOpacity ?? DEFAULT_LEFT_SIDEBAR_TINT_OPACITY}
            defaultValue={DEFAULT_LEFT_SIDEBAR_TINT_OPACITY}
            min={0}
            max={MAX_LEFT_SIDEBAR_TINT_OPACITY}
            step={0.01}
            suffix={t(
              'auto.components.settings.AppearancePane.leftSidebarAppearance.tintOpacityRange',
              '0 to {{max}}',
              { max: MAX_LEFT_SIDEBAR_TINT_OPACITY }
            )}
            onChange={(leftSidebarTintOpacity) => updateSettings({ leftSidebarTintOpacity })}
          />
        </div>
      ) : null}
    </div>
  )
}
