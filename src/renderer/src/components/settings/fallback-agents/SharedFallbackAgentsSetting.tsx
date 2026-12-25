// One shared fallback-agent list; the host that runs a chat or worker moves it, so it lives on that host.
import { useTranslate } from '@/i18n/use-translate'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { SettingsRow } from '../form-controls/SettingsFormControls'
import type { SettingsHostScope } from '@/runtime/hosts/selection/settings-host-scope'
import { getHostSettingUnsupportedNote } from '../host-scope/use-host-setting'
import { FallbackAgentListEditor } from './FallbackAgentListEditor'
import type { SharedFallbackList } from './use-shared-fallback-lists'

export function SharedFallbackAgentsSetting({
  list,
  hostScope,
  hostLabel,
  setting,
  title,
  description
}: {
  list: SharedFallbackList
  hostScope: SettingsHostScope
  hostLabel: string
  setting: 'sharedFallbackAgents' | 'sharedWorkerFallbackAgents'
  title: string
  description: string
}): React.JSX.Element {
  const t = useTranslate()
  // The host takes this list only from a paired desktop app, never from a browser.
  const webClient = isWebClientLocation()
  const ready = list.state === 'ready' && !list.readOnly && hostScope.available && !webClient
  return (
    <SettingsRow
      alignTop
      setting={setting}
      label={title}
      description={
        list.state === 'unsupported'
          ? getHostSettingUnsupportedNote(hostLabel, t)
          : webClient
            ? `${description} ${t('settings.fallbackAgents.desktopOnly', 'Change it from the Orca desktop app.')}`
            : description
      }
      control={null}
      note={
        <div className="pt-1.5">
          <FallbackAgentListEditor
            // A host switch drops a half-typed model instead of saving it on the other host.
            key={JSON.stringify(hostScope.target)}
            label={title}
            value={list.list}
            catalogTarget={hostScope.target}
            hidden={list.hidden}
            disabled={!ready}
            onChange={list.edit}
          />
        </div>
      }
    />
  )
}
