import { useTranslate } from '@/i18n/use-translate'
import {
  getLocalExecutionHostLabel,
  toRuntimeExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import { translateLocalExecutionHostLabel } from '../../../runtime/hosts/display/execution-host-label'
import type { PublicKnownRuntimeEnvironment } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  SettingsSearchableSelect,
  type SettingsSearchableSelectOption
} from '../form-controls/SettingsSearchableSelect'
import type { SettingsHostScope } from './settings-host-scope'

const LOCAL_VALUE = 'local'
const ENVIRONMENT_VALUE_PREFIX = 'environment:'

type SettingsHostScopePickerProps = {
  scope: SettingsHostScope
  environments: readonly PublicKnownRuntimeEnvironment[]
  onChoose: (choice: RuntimeClientTarget) => void
}

export function shouldShowSettingsHostScopePicker(
  scope: SettingsHostScope,
  environments: readonly PublicKnownRuntimeEnvironment[]
): boolean {
  return environments.length > 0 || scope.target.kind === 'environment'
}

export function SettingsHostScopePicker({
  scope,
  environments,
  onChoose
}: SettingsHostScopePickerProps): React.JSX.Element {
  const t = useTranslate()
  // Subscribe narrowly so renames and SSH label updates refresh the host picker.
  const hostSettingOverrides = useAppStoreKey(
    'settings',
    (settings) => settings?.hostSettingOverrides
  )
  const sshTargetLabels = useAppStoreKey('sshTargetLabels')
  const scopeEnvironmentId = runtimeTargetEnvironmentId(scope.target)
  const value = scopeEnvironmentId
    ? `${ENVIRONMENT_VALUE_PREFIX}${scopeEnvironmentId}`
    : LOCAL_VALUE
  const label = t('auto.components.settings.SettingsHostScopePicker.label', 'Host')
  const selectedEnvironmentAvailable = environments.some(
    (environment) => environment.id === scopeEnvironmentId
  )
  const labelState = {
    ...useAppStore.getState(),
    settings: hostSettingOverrides ? { hostSettingOverrides } : null,
    runtimeEnvironments: environments,
    sshTargetLabels
  }
  const options: SettingsSearchableSelectOption[] = [
    {
      value: LOCAL_VALUE,
      label: translateLocalExecutionHostLabel(getLocalExecutionHostLabel())
    },
    ...environments
      .filter((environment) => scope.available || environment.id !== scopeEnvironmentId)
      .map((environment) => {
        const displayLabel = selectExecutionHostDisplayLabel(
          labelState,
          toRuntimeExecutionHostId(environment.id),
          { t }
        )
        return {
          value: `${ENVIRONMENT_VALUE_PREFIX}${environment.id}`,
          label: displayLabel,
          keywords:
            displayLabel === environment.name
              ? [environment.id]
              : [environment.id, environment.name]
        }
      })
  ]
  if (scopeEnvironmentId && (!scope.available || !selectedEnvironmentAvailable)) {
    options.push({
      value,
      label: scope.available
        ? t('auto.components.settings.SettingsHostScopePicker.loading', 'Loading hosts…')
        : t(
            'auto.components.settings.SettingsHostScopePicker.unavailable',
            '{{value0}} (unavailable)',
            { value0: scopeEnvironmentId }
          ),
      keywords: [scopeEnvironmentId],
      disabled: true
    })
  }
  return (
    <div className="flex min-w-0 items-center text-settings-detail">
      <span className="sr-only">{label}</span>
      <SettingsSearchableSelect
        compact
        ariaLabel={label}
        value={value}
        groups={[{ key: 'settings-hosts', options }]}
        searchPlaceholder={t(
          'auto.components.settings.SettingsSearchableSelect.searchHosts',
          'Search hosts…'
        )}
        onValueChange={(next) =>
          onChoose(
            next.startsWith(ENVIRONMENT_VALUE_PREFIX)
              ? {
                  kind: 'environment',
                  environmentId: next.slice(ENVIRONMENT_VALUE_PREFIX.length)
                }
              : { kind: 'local' }
          )
        }
      />
    </div>
  )
}

/** Shown in place of a host-owned pane whose chosen server is no longer saved. */
export function SettingsHostScopeUnavailableNotice(): React.JSX.Element {
  const t = useTranslate()
  return (
    <p className="text-sm text-muted-foreground">
      {t(
        'auto.components.settings.SettingsHostScopePicker.unavailableNotice',
        'This server is no longer saved, so nothing can be shown for it. Choose another host at the top of Settings.'
      )}
    </p>
  )
}
