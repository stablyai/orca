import { useRef } from 'react'
import { toast } from 'sonner'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { NumberField, SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import type { SettingsHostScope } from '@/runtime/hosts/selection/settings-host-scope'
import {
  getHostSettingUnsupportedNote,
  getHostSettingUpdateFailedMessage,
  useHostSetting
} from '../host-scope/use-host-setting'
import { useLocalHostRename } from '@/runtime/hosts/display/saved-host-name'
import { usePickedSettingsHostName } from '../host-scope/setting-scope-label'
import { getLocalExecutionHostLabel } from '#shared/execution-host/execution-host'
import {
  getNestedWorkerDepthDescription,
  getNestedWorkerDepthTitle
} from './nested-worker-depth-copy'
import {
  getWorkerAutoReleaseDescription,
  getWorkerAutoReleaseTitle
} from './worker-auto-release-copy'
import {
  getCoordinatorApprovalsDescription,
  getCoordinatorApprovalsTitle
} from './coordinator-approvals-copy'
import { getOwnerControlDescription, getOwnerControlTitle } from './owner-control-copy'
import { copyNewOwnerControlKey } from './owner-control-key'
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
  const pickedHostName = usePickedSettingsHostName()
  const localRename = useLocalHostRename()
  const hostLabel = pickedHostName ?? localRename ?? getLocalExecutionHostLabel()
  const host = {
    owner: hostScope.target,
    available: hostScope.available,
    localSettings: settings,
    updateLocalSettings: updateSettings,
    updateFailedMessage: getHostSettingUpdateFailedMessage(hostLabel, t)
  }
  const depth = useHostSetting({ ...host, settingKey: 'nestedWorkerMaxDepth' })
  const autoRelease = useHostSetting({
    ...host,
    settingKey: 'orchestrationWorkerAutoReleaseEnabled'
  })
  const approvals = useHostSetting({
    ...host,
    settingKey: 'orchestrationCoordinatorApprovalsEnabled'
  })
  const ownerKey = useHostSetting({ ...host, settingKey: 'ownerControlKeyHash' })
  const updateNote = getHostSettingUnsupportedNote(hostLabel, t)
  const loadFailedNote = t(
    'components.settings.hostScope.loadFailed',
    'Could not load settings for this host.'
  )
  const note = (state: string): string | undefined =>
    state === 'error' || !hostScope.available
      ? loadFailedNote
      : state === 'unsupported' || state === 'read-only'
        ? updateNote
        : undefined
  const depthState = depth.readOnly ? 'read-only' : depth.setting.state
  const autoReleaseState = autoRelease.readOnly ? 'read-only' : autoRelease.setting.state
  const approvalsState = approvals.readOnly ? 'read-only' : approvals.setting.state
  const ownerKeyState = ownerKey.readOnly ? 'read-only' : ownerKey.setting.state
  const ownerControlOn = 'value' in ownerKey.setting && ownerKey.setting.value !== ''
  // A second click during the copy must not leave a later write to turn it back on after an off.
  const turningOnOwnerControl = useRef(false)
  const toggleOwnerControl = async (): Promise<void> => {
    if (ownerControlOn) {
      await ownerKey.update('')
      return
    }
    if (turningOnOwnerControl.current) {
      return
    }
    turningOnOwnerControl.current = true
    try {
      // update() reports its own failures, so only the copy can reject here.
      await ownerKey.update(await copyNewOwnerControlKey())
    } catch (error) {
      console.error('Failed to copy the owner control key:', error)
      toast.error(
        t(
          'auto.components.settings.OrchestrationPane.ownerControlCopyFailed',
          'Could not copy the key. Owner control stays off.'
        )
      )
    }
    turningOnOwnerControl.current = false
  }
  return (
    <>
      <NumberField
        label={getNestedWorkerDepthTitle(t)}
        description={note(depthState) ?? getNestedWorkerDepthDescription(t)}
        value={'value' in depth.setting ? depth.setting.value : undefined}
        min={1}
        integer
        disabled={depthState !== 'ready' || !hostScope.available}
        onChange={(nestedWorkerMaxDepth) => void depth.update(nestedWorkerMaxDepth)}
      />
      <SettingsSwitchRow
        label={getWorkerAutoReleaseTitle(t)}
        description={note(autoReleaseState) ?? getWorkerAutoReleaseDescription(t)}
        checked={'value' in autoRelease.setting && autoRelease.setting.value}
        ariaLabel={getWorkerAutoReleaseTitle(t)}
        disabled={autoReleaseState !== 'ready' || !hostScope.available}
        onChange={() => {
          if ('value' in autoRelease.setting) {
            void autoRelease.update(!autoRelease.setting.value)
          }
        }}
      />
      <SettingsSwitchRow
        label={getCoordinatorApprovalsTitle(t)}
        description={note(approvalsState) ?? getCoordinatorApprovalsDescription(t, hostLabel)}
        checked={'value' in approvals.setting && approvals.setting.value}
        ariaLabel={getCoordinatorApprovalsTitle(t)}
        disabled={approvalsState !== 'ready' || !hostScope.available}
        onChange={() => {
          if ('value' in approvals.setting) {
            void approvals.update(!approvals.setting.value)
          }
        }}
      />
      <SettingsSwitchRow
        label={getOwnerControlTitle(t)}
        description={note(ownerKeyState) ?? getOwnerControlDescription(t)}
        checked={ownerControlOn}
        ariaLabel={getOwnerControlTitle(t)}
        disabled={ownerKeyState !== 'ready' || !hostScope.available}
        onChange={() => void toggleOwnerControl()}
      />
    </>
  )
}
