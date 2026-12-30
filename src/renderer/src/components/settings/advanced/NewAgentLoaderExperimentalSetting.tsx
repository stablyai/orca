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
    </SearchableSetting>
  )
}
