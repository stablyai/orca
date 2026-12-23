import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { SettingsSearchEntry } from '../search/settings-search'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { useTranslate } from '@/i18n/use-translate'
import { getReduceVisualEffectsEntries } from './appearance-reduce-visual-effects-search'

export function ReduceVisualEffectsSetting({
  entry,
  enabled,
  updateSettings
}: {
  entry: SettingsSearchEntry | undefined
  enabled: boolean
  updateSettings: (updates: Partial<GlobalSettings>) => void
}): React.JSX.Element {
  const t = useTranslate()
  const title = t('settings.appearance.reduceVisualEffects.08c854149e', 'Reduce visual effects')
  return (
    <SearchableSetting
      title={title}
      description={entry?.description}
      keywords={entry?.keywords ?? getReduceVisualEffectsEntries()[0]?.keywords}
    >
      <SettingsSwitchRow
        label={title}
        description={entry?.description}
        checked={enabled}
        onChange={() => updateSettings({ reduceVisualEffects: !enabled })}
      />
    </SearchableSetting>
  )
}
