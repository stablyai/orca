// The shared fallback-agent list; the host that runs a chat moves it, so it lives on that host.
import { useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { appStoreActions } from '@/store/actions'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import {
  readSharedFallbackEntries,
  sharedFallbackSettingWrite,
  withUnknownSharedFallbackEntries,
  type FallbackAgentEntry
} from '#shared/settings/fallback-agent-entries'
import { SettingsRow } from '../form-controls/SettingsFormControls'
import type { SettingsHostScope } from '@/runtime/hosts/selection/settings-host-scope'
import {
  getHostSettingUnsupportedNote,
  getHostSettingUpdateFailedMessage,
  useHostSetting,
  useSettingsHostLabel
} from '../host-scope/use-host-setting'
import { FallbackAgentListEditor } from './FallbackAgentListEditor'
import { pendingWrittenFallbackNames, type WrittenFallbackNames } from './fallback-agent-list-edit'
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
  const scope = JSON.stringify(hostScope.target)
  const readNames = agents.state === 'ready' ? agents.value : []
  // The same write changed the agent names, which a server's reply only gives the entries' reader.
  // Until the names' re-read brings a change, they are the ones the host wrote, not the stale ones.
  const [written, setWritten] = useState<WrittenFallbackNames>()
  const pending = pendingWrittenFallbackNames(written, scope, readNames)
  if (pending !== written) {
    setWritten(pending)
  }
  const namesNow = pending ? pending.names : readNames
  const saved = {
    sharedFallbackAgents: namesNow,
    sharedFallbackEntries: setting.state === 'ready' ? setting.value : []
  }
  // Unknown agents are kept after the shown rows, so they take up rows of the cap too.
  const hidden = withUnknownSharedFallbackEntries(saved, []).length
  const update = async (edited: FallbackAgentEntry[]): Promise<void> => {
    const stale = JSON.stringify(readNames)
    const next = withUnknownSharedFallbackEntries(saved, edited)
    if (await entries.update(next)) {
      const { sharedFallbackAgents } = sharedFallbackSettingWrite({ sharedFallbackEntries: next })
      setWritten({ scope, stale, names: sharedFallbackAgents })
      names.reread()
    }
  }
  // The host takes this list only from a paired desktop app, never from a browser.
  const webClient = isWebClientLocation()
  const ready = setting.state === 'ready' && !readOnly && hostScope.available && !webClient
  const [list, editList] = usePendingSettingValue(
    setting.state === 'ready'
      ? readSharedFallbackEntries({
          sharedFallbackAgents: namesNow,
          sharedFallbackEntries: setting.value
        })
      : [],
    update,
    scope
  )
  return (
    <SettingsRow
      alignTop
      setting="sharedFallbackAgents"
      label={title}
      description={
        setting.state === 'unsupported'
          ? getHostSettingUnsupportedNote(hostLabel, t)
          : webClient
            ? `${description} ${t('settings.fallbackAgents.desktopOnly', 'Change it from the Orca desktop app.')}`
            : description
      }
      control={null}
      note={
        <div className="pt-1.5">
          <FallbackAgentListEditor
            label={title}
            value={list}
            catalogTarget={hostScope.target}
            hidden={hidden}
            disabled={!ready}
            onChange={editList}
          />
        </div>
      }
    />
  )
}
