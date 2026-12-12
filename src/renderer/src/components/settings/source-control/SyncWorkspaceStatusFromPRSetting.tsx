import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { Label } from '../../ui/label'
import { Switch } from '../../ui/switch'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import type { SettingsHostScope } from '../host-scope/settings-host-scope'
import {
  getHostSettingUnsupportedNote,
  getHostSettingUpdateFailedMessage,
  useHostSetting,
  useSettingsHostLabel
} from '../host-scope/use-host-setting'
import { useTranslate } from '@/i18n/use-translate'
import {
  getSyncWorkspaceStatusFromPRDescription,
  getSyncWorkspaceStatusFromPRKeywords,
  getSyncWorkspaceStatusFromPRTitle
} from './sync-workspace-status-from-pr-setting'

/** The host that owns a workspace moves its card, so the switch reads and writes that host. */
export function SyncWorkspaceStatusFromPRSetting({
  hostScope,
  settings,
  updateSettings
}: {
  hostScope: SettingsHostScope
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
}): React.JSX.Element {
  const t = useTranslate()
  const title = getSyncWorkspaceStatusFromPRTitle(t)
  const description = getSyncWorkspaceStatusFromPRDescription(t)
  const hostLabel = useSettingsHostLabel(hostScope.target)
  const { setting, update } = useHostSetting({
    owner: hostScope.target,
    settingKey: 'syncWorkspaceStatusFromPR',
    localSettings: settings,
    updateLocalSettings: updateSettings,
    updateFailedMessage: getHostSettingUpdateFailedMessage(hostLabel, t)
  })
  return (
    <SearchableSetting
      title={title}
      description={description}
      keywords={getSyncWorkspaceStatusFromPRKeywords(t)}
      className="flex items-center justify-between gap-4 py-3"
    >
      <div className="space-y-0.5">
        <Label>{title}</Label>
        <p className="text-xs text-muted-foreground">
          {setting.state === 'unsupported'
            ? getHostSettingUnsupportedNote(hostLabel, t)
            : description}
        </p>
      </div>
      <Switch
        aria-label={title}
        checked={setting.state === 'ready' && setting.value}
        disabled={setting.state !== 'ready' || !hostScope.available}
        onCheckedChange={(checked) => void update(checked)}
      />
    </SearchableSetting>
  )
}
