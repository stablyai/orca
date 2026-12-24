import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { Label } from '../../ui/label'
import { Switch } from '@/components/ui/switch'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { matchesSettingsSearch } from '../search/settings-search'
import { getExperimentalSearchEntry } from './experimental-search'

export function LiveCallExperimentalSetting({
  searchQuery,
  settings,
  updateSettings
}: {
  searchQuery: string
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
}): React.JSX.Element | null {
  const entry = getExperimentalSearchEntry().liveCall
  if (!matchesSettingsSearch(searchQuery, [entry])) {
    return null
  }
  return (
    <SearchableSetting
      title={entry.title}
      description={entry.description}
      keywords={entry.keywords}
      className="space-y-3 py-3"
      id="experimental-live-call"
    >
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 shrink space-y-0.5">
          <Label>{entry.title}</Label>
          <p className="text-xs text-muted-foreground">{entry.description}</p>
        </div>
        <Switch
          aria-label={entry.title}
          checked={settings.experimentalLiveCall === true}
          onCheckedChange={(checked) => updateSettings({ experimentalLiveCall: checked })}
        />
      </div>
    </SearchableSetting>
  )
}
