import { useId } from 'react'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { newAgentLoaderEnabled } from '#shared/settings/new-agent-loader'
import { useTranslate } from '@/i18n/use-translate'
import { Label } from '../../ui/label'
import { Switch } from '../../ui/switch'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { getExperimentalSearchEntry } from './experimental-search'

export function NewAgentLoaderExperimentalSetting({
  settings,
  updateSettings
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
}): React.JSX.Element {
  const t = useTranslate()
  const entry = getExperimentalSearchEntry(t).newAgentLoader
  const smoothDescriptionId = useId()
  const smoothLabel = t('settings.experimental.newAgentLoader.smooth', 'Smoother dots')
  return (
    <SearchableSetting
      title={entry.title}
      description={entry.description}
      keywords={entry.keywords}
      className="space-y-3 py-3"
      id="experimental-new-agent-loader"
    >
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 shrink space-y-0.5">
          <Label>{entry.title}</Label>
          <p className="text-xs text-muted-foreground">{entry.description}</p>
        </div>
        <Switch
          aria-label={entry.title}
          checked={newAgentLoaderEnabled(settings)}
          onCheckedChange={(checked) =>
            void updateSettings({ experimentalNewAgentLoader: checked })
          }
        />
      </div>
      {newAgentLoaderEnabled(settings) && (
        <div className="flex items-start justify-between gap-4 pl-4">
          <div className="min-w-0 shrink space-y-0.5">
            <Label>{smoothLabel}</Label>
            <p id={smoothDescriptionId} className="text-xs text-muted-foreground">
              {t(
                'settings.experimental.newAgentLoader.smoothDescription',
                'Animate at 60 frames per second instead of 12. This can use more GPU power.'
              )}
            </p>
          </div>
          <Switch
            aria-label={smoothLabel}
            aria-describedby={smoothDescriptionId}
            checked={settings.smoothAgentLoader === true}
            onCheckedChange={(checked) => void updateSettings({ smoothAgentLoader: checked })}
          />
        </div>
      )}
    </SearchableSetting>
  )
}
