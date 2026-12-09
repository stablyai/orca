import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { useTranslate } from '@/i18n/use-translate'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { getExperimentalSearchEntry } from './experimental-search'

export function GridViewExperimentalSetting({
  settings,
  updateSettings
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
}): React.JSX.Element {
  const t = useTranslate()
  const entry = getExperimentalSearchEntry().gridView
  return (
    <SearchableSetting
      title={entry.title}
      description={entry.description}
      keywords={entry.keywords}
      className="space-y-3 py-3"
      id="experimental-grid-view"
    >
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 shrink space-y-1.5">
          <Label>{entry.title}</Label>
          <p className="text-xs text-muted-foreground">
            {t(
              'gridView.settings.copy',
              'Shows several projects side by side, each with its own tabs. Drag a project from the sidebar onto the workspace, or use Add to View on its menu. Desktop only; turning this off closes the view.'
            )}
          </p>
        </div>
        <Switch
          aria-label={entry.title}
          checked={settings.experimentalGridView === true}
          onCheckedChange={(checked) => updateSettings({ experimentalGridView: checked })}
        />
      </div>
    </SearchableSetting>
  )
}
