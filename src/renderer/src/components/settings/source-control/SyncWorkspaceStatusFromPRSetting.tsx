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
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'

export const SYNC_WORKSPACE_STATUS_FROM_PR_KEYWORDS = [
  'board',
  'workspace status',
  'pull request',
  'merged',
  'done',
  'in review',
  'kanban',
  'sync'
]

export function getSyncWorkspaceStatusFromPRTitle(t: Translate = translate): string {
  return t(
    'auto.components.settings.GitPane.syncWorkspaceStatusFromPRTitle',
    'Sync board status with pull requests'
  )
}

export function getSyncWorkspaceStatusFromPRDescription(t: Translate = translate): string {
  return t(
    'auto.components.settings.GitPane.syncWorkspaceStatusFromPRDescription',
    'Moves a workspace on the board when its linked pull request changes: a draft stays In progress, an open pull request goes to In review, and a merged or closed one goes to Done. A card you move yourself stays put until the pull request changes again. Turning this on also moves workspaces whose pull request already changed.'
  )
}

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
      keywords={SYNC_WORKSPACE_STATUS_FROM_PR_KEYWORDS}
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
