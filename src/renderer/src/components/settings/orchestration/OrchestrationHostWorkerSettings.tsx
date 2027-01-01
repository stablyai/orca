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
import { useTranslate } from '../../../i18n/use-translate'
import {
  DEFAULT_WORKER_NO_PROGRESS_MINUTES,
  DEFAULT_WORKER_TOOL_QUIET_MINUTES,
  MAX_WORKER_INACTIVITY_MINUTES
} from '#shared/orchestration/workers/worker-inactivity-settings'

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
  const noProgress = useHostSetting({
    ...host,
    settingKey: 'orchestrationWorkerNoProgressMinutes'
  })
  const toolQuiet = useHostSetting({
    ...host,
    settingKey: 'orchestrationWorkerToolQuietMinutes'
  })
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
  const inactivityRows = [
    {
      field: noProgress,
      label: t('components.settings.orchestration.workerNoProgress', 'Worker no-progress reminder'),
      description: t(
        'components.settings.orchestration.workerNoProgressDescription',
        'Minutes without progress before Orca alerts the coordinator. Applies when a chat worker starts working.'
      ),
      defaultValue: DEFAULT_WORKER_NO_PROGRESS_MINUTES
    },
    {
      field: toolQuiet,
      label: t('components.settings.orchestration.workerToolQuiet', 'Worker quiet-tool reminder'),
      description: t(
        'components.settings.orchestration.workerToolQuietDescription',
        'Minutes without output from a running tool before Orca alerts the coordinator. Applies when a chat worker starts working.'
      ),
      defaultValue: DEFAULT_WORKER_TOOL_QUIET_MINUTES
    }
  ]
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
      {inactivityRows.map(({ field, label, description, defaultValue }) => {
        const state = field.readOnly ? 'read-only' : field.setting.state
        return (
          <NumberField
            key={label}
            label={label}
            description={note(state) ?? description}
            value={'value' in field.setting ? field.setting.value : undefined}
            defaultValue={defaultValue}
            min={1}
            max={MAX_WORKER_INACTIVITY_MINUTES}
            integer
            disabled={state !== 'ready' || !hostScope.available}
            onChange={async (minutes) => {
              await field.update(minutes)
            }}
          />
        )
      })}
    </>
  )
}
