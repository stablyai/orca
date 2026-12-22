// The shared fallback-agent list; the host that runs a chat moves it, so it lives on that host.
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import {
  readSharedFallbackEntries,
  type FallbackAgentEntry
} from '../../../../../shared/settings/fallback-agent-entries'
import { SettingsRow } from '../form-controls/SettingsFormControls'
import type { SettingsHostScope } from '../host-scope/settings-host-scope'
import {
  getHostSettingUnsupportedNote,
  getHostSettingUpdateFailedMessage,
  useHostSetting,
  useSettingsHostLabel
} from '../host-scope/use-host-setting'
import { FallbackAgentListEditor } from './FallbackAgentListEditor'
import { usePendingSettingValue } from './use-pending-setting-value'

export function SharedFallbackAgentsSetting({
  settings,
  hostScope,
  title,
  description
}: {
  settings: GlobalSettings
  hostScope: SettingsHostScope
  title: string
  description: string
}): React.JSX.Element {
  const t = useTranslate()
  const hostLabel = useSettingsHostLabel(hostScope.target)
  const hostSetting = {
    owner: hostScope.target,
    localSettings: settings,
    // The throwing variant, so a failed local save shows the toast instead of only logging.
    updateLocalSettings: appStoreActions.updateSettingsOrThrow,
    updateFailedMessage: getHostSettingUpdateFailedMessage(hostLabel, t)
  }
  // Edits write the entries, and the host names their agents in sharedFallbackAgents itself.
  const names = useHostSetting({ ...hostSetting, settingKey: 'sharedFallbackAgents' })
  const agents = names.setting
  const entries = useHostSetting({
    ...hostSetting,
    settingKey: 'sharedFallbackEntries'
  })
  const { setting, readOnly } = entries
  // The same write changed the agent names, which a server's reply only gives the entries' reader.
  const update = async (next: FallbackAgentEntry[]): Promise<void> => {
    await entries.update(next)
    names.reread()
  }
  const ready = setting.state === 'ready' && !readOnly && hostScope.available
  const [list, editList] = usePendingSettingValue(
    setting.state === 'ready'
      ? readSharedFallbackEntries({
          sharedFallbackAgents: agents.state === 'ready' ? agents.value : [],
          sharedFallbackEntries: setting.value
        })
      : [],
    update,
    JSON.stringify(hostScope.target)
  )
  return (
    <SettingsRow
      alignTop
      setting="sharedFallbackAgents"
      label={title}
      description={
        setting.state === 'unsupported' ? getHostSettingUnsupportedNote(hostLabel, t) : description
      }
      control={null}
      note={
        <div className="pt-1.5">
          <FallbackAgentListEditor
            label={title}
            value={list}
            catalogTarget={hostScope.target}
            disabled={!ready}
            onChange={editList}
          />
        </div>
      }
    />
  )
}
