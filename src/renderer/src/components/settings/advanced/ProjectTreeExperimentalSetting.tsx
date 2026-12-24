import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { isProjectTreeOn } from '../../../../../shared/sidebar-list/project-tree-settings'
import { Label } from '../../ui/label'
import { Switch } from '../../ui/switch'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { getExperimentalSearchEntry } from './experimental-search'

export function ProjectTreeExperimentalSetting({
  settings,
  updateSettings
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
}): React.JSX.Element {
  const { title, description, keywords } = getExperimentalSearchEntry().projectTree
  return (
    <SearchableSetting
      title={title}
      description={description}
      keywords={keywords}
      className="space-y-3 py-3"
      id="experimental-project-tree"
    >
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 shrink space-y-1.5">
          <Label>{title}</Label>
          <p className="text-xs text-muted-foreground">{description}</p>
        </div>
        <Switch
          aria-label={title}
          checked={isProjectTreeOn(settings)}
          onCheckedChange={(checked) => {
            updateSettings({ experimentalProjectTree: checked })
          }}
        />
      </div>
    </SearchableSetting>
  )
}
