import { useTranslate } from '@/i18n/use-translate'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { getLocalExecutionHostLabel } from '../../../../../shared/execution-host/execution-host'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import type { SettingsHostScope } from '../host-scope/settings-host-scope'
import {
  getHostSettingUnsupportedNote,
  getHostSettingUpdateFailedMessage,
  useHostSetting
} from '../host-scope/use-host-setting'
import { usePickedSettingsHostName } from '../host-scope/setting-scope-label'
import { getWorkspaceCleanupSettingsSearchParts } from './workspace-cleanup-settings-search'

/** The host's cleanup runner enforces this switch, so the row reads and writes the host Settings shows. */
export function WorkspaceCleanupUnattendedDeletionRow({
  hostScope,
  settings,
  updateSettings
}: {
  hostScope: SettingsHostScope
  settings: GlobalSettings | null
  updateSettings: (updates: Partial<GlobalSettings>) => Promise<void> | void
}): React.JSX.Element {
  const t = useTranslate()
  const search = getWorkspaceCleanupSettingsSearchParts().unattendedDeletion
  const hostLabel = usePickedSettingsHostName() ?? getLocalExecutionHostLabel()
  const deletion = useHostSetting({
    owner: hostScope.target,
    available: hostScope.available,
    settingKey: 'workspaceCleanupUnattendedDeletion',
    localSettings: settings ?? {},
    updateLocalSettings: updateSettings,
    updateFailedMessage: getHostSettingUpdateFailedMessage(hostLabel, t)
  })
  const state = deletion.readOnly ? 'read-only' : deletion.setting.state
  const note =
    state === 'error' || !hostScope.available
      ? t('components.settings.hostScope.loadFailed', 'Could not load settings for this host.')
      : state === 'unsupported' || state === 'read-only'
        ? getHostSettingUnsupportedNote(hostLabel, t)
        : undefined
  return (
    <SearchableSetting {...search}>
      <SettingsSwitchRow
        label={search.title}
        description={note ?? search.description}
        checked={'value' in deletion.setting && deletion.setting.value}
        ariaLabel={search.title}
        disabled={state !== 'ready' || !hostScope.available}
        onChange={() => {
          if ('value' in deletion.setting) {
            void deletion.update(!deletion.setting.value)
          }
        }}
      />
    </SearchableSetting>
  )
}
