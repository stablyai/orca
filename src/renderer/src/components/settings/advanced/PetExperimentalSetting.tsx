import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { useTranslate } from '@/i18n/use-translate'
import { Label } from '../../ui/label'
import { Switch } from '../../ui/switch'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { getExperimentalSearchEntry } from './experimental-search'

export function PetExperimentalSetting({
  settings,
  updateSettings
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
}): React.JSX.Element {
  const t = useTranslate()

  return (
    <SearchableSetting
      title={t('auto.components.settings.ExperimentalPane.dd6f0a1d45', 'Pet')}
      description={t(
        'auto.components.settings.ExperimentalPane.0e89a574ae',
        'Floating animated pet in the bottom-right corner.'
      )}
      keywords={getExperimentalSearchEntry(t).pet.keywords}
      className="space-y-3 py-3"
      id="experimental-pet"
    >
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 shrink space-y-1.5">
          <Label>{t('auto.components.settings.ExperimentalPane.dd6f0a1d45', 'Pet')}</Label>
          <p className="text-xs text-muted-foreground">
            {t(
              'auto.components.settings.ExperimentalPane.ca2219fe5e',
              'Show a pet in the bottom right. Use the status bar pet menu to change it, upload an image or hide it.'
            )}
          </p>
        </div>
        <Switch
          aria-label={t('auto.components.settings.ExperimentalPane.dd6f0a1d45', 'Pet')}
          checked={settings.experimentalPet}
          onCheckedChange={(checked) => {
            updateSettings({ experimentalPet: checked })
          }}
        />
      </div>
    </SearchableSetting>
  )
}
