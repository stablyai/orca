import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { useTranslate } from '@/i18n/use-translate'
import { Label } from '../../ui/label'
import { Switch } from '../../ui/switch'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { getExperimentalSearchEntry } from './experimental-search'

export function SharedCodexServersExperimentalSetting({
  settings,
  updateSettings
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
}): React.JSX.Element {
  const t = useTranslate()
  const enabled = settings.experimentalSharedCodexServers === true

  return (
    <SearchableSetting
      title={t(
        'auto.components.settings.ExperimentalPane.sharedCodexServers.title',
        'Shared Codex servers'
      )}
      description={t(
        'auto.components.settings.ExperimentalPane.sharedCodexServers.description',
        'Run Codex chats with matching settings in one process.'
      )}
      keywords={getExperimentalSearchEntry(t).sharedCodexServers.keywords}
      className="space-y-3 py-3"
      id="experimental-shared-codex-servers"
    >
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 shrink space-y-0.5">
          <Label>
            {t(
              'auto.components.settings.ExperimentalPane.sharedCodexServers.title',
              'Shared Codex servers'
            )}
          </Label>
          <p className="text-xs text-muted-foreground">
            {t(
              'auto.components.settings.ExperimentalPane.sharedCodexServers.copy',
              'New local chats start faster and use less memory. If the process crashes, all shared chats reconnect. Remote and WSL chats keep separate processes.'
            )}
          </p>
        </div>
        <Switch
          checked={enabled}
          aria-label={t(
            'auto.components.settings.ExperimentalPane.sharedCodexServers.toggleLabel',
            'Toggle shared Codex servers'
          )}
          onCheckedChange={(checked) =>
            updateSettings({
              experimentalSharedCodexServers: checked,
              experimentalSharedCodexServersUserSet: true
            })
          }
        />
      </div>
    </SearchableSetting>
  )
}
