import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { getLocalExecutionHostLabel } from '#shared/execution-host/execution-host'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { useLocalHostRename } from '@/runtime/hosts/display/saved-host-name'
import type { SettingsHostScope } from '@/runtime/hosts/selection/settings-host-scope'
import { Label } from '../../ui/label'
import { SettingsSegmentedControl } from '../form-controls/SettingsFormControls'
import { usePickedSettingsHostName } from '../host-scope/setting-scope-label'
import {
  getHostSettingUnsupportedNote,
  getHostSettingUpdateFailedMessage,
  useHostSetting
} from '../host-scope/use-host-setting'
import { searchKeywords } from '../search/settings-search-keywords'
import { SearchableSetting } from '../section-layout/SearchableSetting'

const LIMITS = [1, 2, 3, 5]

export function getMissedRunLimitSearchEntry(t: Translate = translate) {
  return {
    title: t('settings.missedAutomationRunLimit.title', 'Missed runs at once'),
    description: t(
      'settings.missedAutomationRunLimit.description',
      'After sleep or a restart, run at most this many missed scheduled runs at a time. The others wait their turn, oldest first.'
    ),
    keywords: searchKeywords(
      [['settings.missedAutomationRunLimit.keywordLimit', 'limit', { aliases: ['concurrent'] }]],
      t
    )
  }
}

/** The host that runs the automations keeps the limit, so the row reads and writes the host Settings shows. */
export function MissedRunLimitSetting({
  hostScope,
  settings,
  updateSettings
}: {
  hostScope: SettingsHostScope
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
}): React.JSX.Element {
  const t = useTranslate()
  const pickedHostName = usePickedSettingsHostName()
  const localRename = useLocalHostRename()
  const hostLabel = pickedHostName ?? localRename ?? getLocalExecutionHostLabel()
  const { setting, readOnly, update } = useHostSetting({
    owner: hostScope.target,
    available: hostScope.available,
    settingKey: 'missedAutomationRunLimit',
    localSettings: settings,
    updateLocalSettings: updateSettings,
    updateFailedMessage: getHostSettingUpdateFailedMessage(hostLabel, t)
  })
  const entry = getMissedRunLimitSearchEntry(t)
  const failed = setting.state === 'error' || !hostScope.available
  const disabled = setting.state !== 'ready' || readOnly || failed
  const note = failed
    ? t('components.settings.hostScope.loadFailed', 'Could not load settings for this host.')
    : setting.state === 'unsupported' || readOnly
      ? getHostSettingUnsupportedNote(hostLabel, t)
      : entry.description
  return (
    <SearchableSetting
      id="automations-missed-run-limit"
      {...entry}
      className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3"
    >
      <div className="min-w-0 grow basis-44 space-y-0.5">
        <Label>{entry.title}</Label>
        <p className="text-xs text-muted-foreground">{note}</p>
      </div>
      <SettingsSegmentedControl<number>
        ariaLabel={entry.title}
        value={setting.state === 'ready' ? (setting.value ?? 0) : -1}
        onChange={(limit) => void update(limit || null)}
        options={[
          { value: 0, label: t('settings.missedAutomationRunLimit.none', 'No limit'), disabled },
          ...LIMITS.map((limit) => ({ value: limit, label: String(limit), disabled }))
        ]}
      />
    </SearchableSetting>
  )
}
