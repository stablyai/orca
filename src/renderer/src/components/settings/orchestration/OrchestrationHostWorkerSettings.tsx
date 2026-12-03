import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { NumberField, SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import type { SettingsHostScope } from '../host-scope/settings-host-scope'
import {
  getHostSettingUnsupportedNote,
  getHostSettingUpdateFailedMessage,
  useHostSetting,
  useSettingsHostLabel
} from '../host-scope/use-host-setting'
import {
  getNestedWorkerDepthDescription,
  getNestedWorkerDepthTitle
} from './nested-worker-depth-copy'
import {
  getWorkerAutoReleaseDescription,
  getWorkerAutoReleaseTitle
} from './worker-auto-release-copy'
import { useTranslate } from '../../../i18n/use-translate'

type OrchestrationHostWorkerSettingsProps = {
  hostScope: SettingsHostScope
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
}

/** A coordinator's own host enforces these, so the rows read and write the host Settings shows. */
export function OrchestrationHostWorkerSettings({
  hostScope,
  settings,
  updateSettings
}: OrchestrationHostWorkerSettingsProps): React.JSX.Element {
  const t = useTranslate()
  const hostLabel = useSettingsHostLabel(hostScope.target)
  const host = {
    owner: hostScope.target,
    localSettings: settings,
    updateLocalSettings: updateSettings,
    updateFailedMessage: getHostSettingUpdateFailedMessage(hostLabel, t)
  }
  const depth = useHostSetting({ ...host, settingKey: 'nestedWorkerMaxDepth' })
  const autoRelease = useHostSetting({
    ...host,
    settingKey: 'orchestrationWorkerAutoReleaseEnabled'
  })
  const updateNote = getHostSettingUnsupportedNote(hostLabel, t)
  const depthState = depth.setting.state
  const autoReleaseState = autoRelease.setting.state
  const blocked = (state: string): boolean => state === 'unsupported' || state === 'read-only'
  return (
    <>
      <NumberField
        label={getNestedWorkerDepthTitle(t)}
        description={blocked(depthState) ? updateNote : getNestedWorkerDepthDescription(t)}
        value={'value' in depth.setting ? depth.setting.value : undefined}
        min={1}
        integer
        disabled={depthState !== 'ready' || !hostScope.available}
        onChange={(nestedWorkerMaxDepth) => void depth.update(nestedWorkerMaxDepth)}
      />
      <SettingsSwitchRow
        label={getWorkerAutoReleaseTitle(t)}
        description={blocked(autoReleaseState) ? updateNote : getWorkerAutoReleaseDescription(t)}
        checked={'value' in autoRelease.setting && autoRelease.setting.value}
        ariaLabel={getWorkerAutoReleaseTitle(t)}
        disabled={autoReleaseState !== 'ready' || !hostScope.available}
        onChange={() => {
          if ('value' in autoRelease.setting) {
            void autoRelease.update(!autoRelease.setting.value)
          }
        }}
      />
    </>
  )
}
