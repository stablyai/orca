import { useTranslate } from '@/i18n/use-translate'
import {
  getLocalExecutionHostLabel,
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { getHostDisplayLabelOverrides } from '#shared/execution-host/host-setting-overrides'
import { translateLocalExecutionHostLabel } from '../../../runtime/hosts/display/execution-host-label'
import type { PublicKnownRuntimeEnvironment } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { SettingsSearchableSelectOption } from '../form-controls/SettingsSearchableSelect'
import { HostScopeSelect } from './HostScopeSelect'
import type { SettingsHostScope } from '@/runtime/hosts/selection/settings-host-scope'
import { useAppStoreKey } from '@/store/use-app-store-keys'

const LOCAL_VALUE = 'local'
const ENVIRONMENT_VALUE_PREFIX = 'environment:'

type SettingsHostScopePickerProps = {
  scope: SettingsHostScope
  environments: readonly PublicKnownRuntimeEnvironment[]
  onChoose: (choice: RuntimeClientTarget) => void
  /** Pages that only list hosts offering a feature (Fleet) leave this computer out when it does not. */
  showLocal?: boolean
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
  onChoose,
  showLocal = true
}: SettingsHostScopePickerProps): React.JSX.Element {
  const t = useTranslate()
  const hostSettingOverrides = useAppStoreKey(
    'settings',
    (settings) => settings?.hostSettingOverrides
  )
  const renames = getHostDisplayLabelOverrides({ hostSettingOverrides })
  const scopeEnvironmentId = runtimeTargetEnvironmentId(scope.target)
  const value = scopeEnvironmentId
    ? `${ENVIRONMENT_VALUE_PREFIX}${scopeEnvironmentId}`
    : LOCAL_VALUE
  const selectedEnvironmentAvailable = environments.some(
    (environment) => environment.id === scopeEnvironmentId
  )
  const localLabel = translateLocalExecutionHostLabel(getLocalExecutionHostLabel())
  const options: SettingsSearchableSelectOption[] = [
    ...(showLocal || !scopeEnvironmentId
      ? [
          {
            value: LOCAL_VALUE,
            label: renames.get(LOCAL_EXECUTION_HOST_ID) ?? localLabel,
            keywords: [localLabel]
          }
        ]
      : []),
    ...environments
      .filter((environment) => scope.available || environment.id !== scopeEnvironmentId)
      .map((environment) => ({
        value: `${ENVIRONMENT_VALUE_PREFIX}${environment.id}`,
        label: renames.get(toRuntimeExecutionHostId(environment.id)) ?? environment.name,
        keywords: [environment.id, environment.name]
      }))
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
    <HostScopeSelect
      value={value}
      options={options}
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
