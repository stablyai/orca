import { useCallback } from 'react'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { useTranslate } from '@/i18n/use-translate'
import { Label } from '../../ui/label'
import { Switch } from '../../ui/switch'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import type { SettingsHostScope } from '@/runtime/hosts/selection/settings-host-scope'
import {
  getHostSettingUnsupportedNote,
  getHostSettingUpdateFailedMessage,
  useHostSetting,
  useSettingsHostLabel
} from '../host-scope/use-host-setting'
import { getExperimentalSearchEntry } from './experimental-search'

/** The host that runs Codex chats decides whether they share servers, so the switch reads and
 *  writes the host picked in Settings. */
export function SharedCodexServersExperimentalSetting({
  settings,
  updateSettings,
  hostScope
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
  hostScope: SettingsHostScope
}): React.JSX.Element {
  const t = useTranslate()
  const hostLabel = useSettingsHostLabel(hostScope.target)
  // An explicit choice outranks the rollout default, so it must be marked as one.
  const updateLocalSettings = useCallback(
    (updates: Partial<GlobalSettings>) =>
      updateSettings({ ...updates, experimentalSharedCodexServersUserSet: true }),
    [updateSettings]
  )
  const { setting, readFailed, readOnly, update } = useHostSetting({
    owner: hostScope.target,
    available: hostScope.available,
    settingKey: 'experimentalSharedCodexServers',
    localSettings: settings,
    updateLocalSettings,
    updateFailedMessage: getHostSettingUpdateFailedMessage(hostLabel, t)
  })
  const enabled = setting.state === 'ready' && setting.value
  const copy =
    setting.state === 'error' || readFailed || !hostScope.available
      ? t('components.settings.hostScope.loadFailed', 'Could not load settings for this host.')
      : setting.state === 'unsupported' || readOnly
        ? getHostSettingUnsupportedNote(hostLabel, t)
        : t(
            'components.settings.experimental.sharedCodexServers.hostCopy',
            'Uses less memory and starts new chats faster. If a shared process crashes, all of its chats reconnect. Applies to Codex chats on {{host}} started after you change it.',
            { host: hostLabel }
          )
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
          <p className="text-xs text-muted-foreground">{copy}</p>
        </div>
        <Switch
          checked={enabled}
          disabled={setting.state !== 'ready' || readFailed || !hostScope.available || readOnly}
          aria-label={t(
            'auto.components.settings.ExperimentalPane.sharedCodexServers.toggleLabel',
            'Toggle shared Codex servers'
          )}
          onCheckedChange={(checked) => void update(checked)}
        />
      </div>
    </SearchableSetting>
  )
}
