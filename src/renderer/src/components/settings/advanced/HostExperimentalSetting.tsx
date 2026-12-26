import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import { Label } from '../../ui/label'
import { Switch } from '../../ui/switch'
import type { SettingsHostScope } from '@/runtime/hosts/selection/settings-host-scope'
import {
  getHostSettingUnsupportedNote,
  getHostSettingUpdateFailedMessage,
  useHostSetting,
  useSettingsHostLabel
} from '../host-scope/use-host-setting'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { matchesSettingsSearch, type SettingsSearchEntry } from '../search/settings-search'

/** An on/off experiment that the host picked in Settings stores and acts on. */
export function HostExperimentalSetting({
  id,
  settingKey,
  entry,
  hostScope,
  settings,
  updateSettings
}: {
  id: string
  settingKey:
    | 'experimentalSlackQuestionCards'
    | 'experimentalShallowCloneRepack'
    | 'experimentalPackIndexDuringMaintenance'
  entry: SettingsSearchEntry
  hostScope: SettingsHostScope
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
}): React.JSX.Element | null {
  const t = useTranslate()
  const searchQuery = useAppStoreKey('settingsSearchQuery')
  const hostLabel = useSettingsHostLabel(hostScope.target)
  const { setting, readOnly, update } = useHostSetting({
    owner: hostScope.target,
    available: hostScope.available,
    settingKey,
    localSettings: settings,
    updateLocalSettings: updateSettings,
    updateFailedMessage: getHostSettingUpdateFailedMessage(hostLabel, t)
  })
  if (!matchesSettingsSearch(searchQuery, [entry])) {
    return null
  }
  const copy =
    setting.state === 'error' || !hostScope.available
      ? t('components.settings.hostScope.loadFailed', 'Could not load settings for this host.')
      : setting.state === 'unsupported' || readOnly
        ? getHostSettingUnsupportedNote(hostLabel, t)
        : entry.description

  return (
    <SearchableSetting
      title={entry.title}
      description={entry.description}
      keywords={entry.keywords}
      className="space-y-3 py-3"
      id={id}
    >
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 shrink space-y-0.5">
          <Label>{entry.title}</Label>
          <p className="text-xs text-muted-foreground">{copy}</p>
        </div>
        <Switch
          aria-label={entry.title}
          checked={setting.state === 'ready' && setting.value}
          disabled={!hostScope.available || setting.state !== 'ready' || readOnly}
          onCheckedChange={(checked) => void update(checked)}
        />
      </div>
    </SearchableSetting>
  )
}
