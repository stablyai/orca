import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { useTranslate } from '@/i18n/use-translate'
import { SettingsRow } from '../form-controls/SettingsFormControls'
import { SettingsSearchableSelect } from '../form-controls/SettingsSearchableSelect'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { getPluginIconThemeSearchEntry } from './appearance-theme-slot-search'
import { useIconThemePickerLabels } from './use-appearance-picker-labels'

export function PluginIconThemeSetting({
  pluginIconTheme,
  updateSettings,
  forceVisible
}: {
  pluginIconTheme: GlobalSettings['pluginIconTheme']
  updateSettings: (updates: Partial<GlobalSettings>) => void
  forceVisible: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const { themes, labels, builtIn } = useIconThemePickerLabels()
  if (themes.length === 0) {
    return null
  }
  const title = t(
    'auto.components.settings.AppearanceInterfaceSection.pluginIconTheme.title',
    'Icon theme'
  )

  return (
    <SearchableSetting
      title={title}
      description={t(
        'auto.components.settings.AppearanceInterfaceSection.pluginIconTheme.description',
        'File and folder icons from an enabled plugin.'
      )}
      keywords={getPluginIconThemeSearchEntry().keywords}
      forceVisible={forceVisible}
    >
      <SettingsRow
        label={title}
        control={
          <SettingsSearchableSelect
            ariaLabel={title}
            value={themes.find((theme) => theme.id === pluginIconTheme)?.id ?? 'built-in'}
            onValueChange={(value) =>
              updateSettings({
                pluginIconTheme: themes.find((theme) => theme.id === value)?.id ?? null
              })
            }
            searchPlaceholder={t(
              'auto.components.settings.AppearanceInterfaceSection.pluginIconTheme.search',
              'Search icon themes…'
            )}
            groups={[
              {
                key: 'icon-themes',
                options: [
                  { value: 'built-in', label: builtIn },
                  ...themes.map((theme) => ({
                    value: theme.id,
                    label: labels.get(theme.id) ?? theme.label
                  }))
                ]
              }
            ]}
          />
        }
      />
    </SearchableSetting>
  )
}
