import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { Label } from '../../ui/label'
import { Switch } from '../../ui/switch'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { getExperimentalSearchEntry } from './experimental-search'
import { useTranslate } from '@/i18n/use-translate'

export function TspSurfacesExperimentalSetting({
  settings,
  updateSettings
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
}): React.JSX.Element {
  const t = useTranslate()
  const title = t('settings.experimental.tspSurfaces.title', 'Native agent surfaces (omp)')
  const description = t(
    'settings.experimental.tspSurfaces.description',
    'Programs that speak the Tern Surface Protocol, such as omp, draw their interface with Orca controls instead of text.'
  )
  return (
    <SearchableSetting
      title={title}
      description={description}
      keywords={getExperimentalSearchEntry().tspSurfaces.keywords}
      className="space-y-3 py-3"
      id="experimental-tsp-surfaces"
    >
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 shrink space-y-0.5">
          <Label>{title}</Label>
          <p className="text-xs text-muted-foreground">
            {t(
              'settings.experimental.tspSurfaces.copy',
              'Programs that speak the Tern Surface Protocol, such as omp, draw their interface with Orca controls instead of text. Applies to programs started after the change.'
            )}
          </p>
        </div>
        <Switch
          aria-label={title}
          checked={settings.experimentalTspSurfaces === true}
          onCheckedChange={(checked) => void updateSettings({ experimentalTspSurfaces: checked })}
        />
      </div>
    </SearchableSetting>
  )
}
