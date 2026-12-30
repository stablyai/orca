import { Pin, PinOff } from 'lucide-react'
import { toast } from 'sonner'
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
import {
  SettingsSearchableSelect,
  type SettingsSearchableSelectOption
} from '../form-controls/SettingsSearchableSelect'
import type { SettingsHostScope } from '@/runtime/hosts/selection/settings-host-scope'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  ENVIRONMENT_VALUE_PREFIX,
  savePinnedSettingsHost,
  settingsHostFromValue
} from './settings-host-pin'

type SettingsHostScopePickerProps = {
  scope: SettingsHostScope
  environments: readonly PublicKnownRuntimeEnvironment[]
  pin?: { value: string | null; onChange: (value: string | null) => void }
  onChoose: (choice: RuntimeClientTarget) => void
}

export function shouldShowSettingsHostScopePicker(
  scope: SettingsHostScope,
  environments: readonly PublicKnownRuntimeEnvironment[],
  pinnedHost: string | null = null
): boolean {
  return pinnedHost !== null || environments.length > 0 || scope.target.kind === 'environment'
}

export function SettingsHostScopePicker({
  scope,
  environments,
  pin,
  onChoose
}: SettingsHostScopePickerProps): React.JSX.Element {
  const t = useTranslate()
  const pinned = pin?.value ?? null
  const hostSettingOverrides = useAppStoreKey(
    'settings',
    (settings) => settings?.hostSettingOverrides
  )
  const renames = getHostDisplayLabelOverrides({ hostSettingOverrides })
  const scopeEnvironmentId = runtimeTargetEnvironmentId(scope.target)
  const value = scopeEnvironmentId ? `${ENVIRONMENT_VALUE_PREFIX}${scopeEnvironmentId}` : 'local'
  const label = t('auto.components.settings.SettingsHostScopePicker.label', 'Host')
  const selectedEnvironmentAvailable = environments.some(
    (environment) => environment.id === scopeEnvironmentId
  )
  const localLabel = translateLocalExecutionHostLabel(getLocalExecutionHostLabel())
  const options: SettingsSearchableSelectOption[] = [
    {
      value: 'local',
      label: renames.get(LOCAL_EXECUTION_HOST_ID) ?? localLabel,
      keywords: [localLabel]
    },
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
  const pinnedOption = options.find((option) => option.value === pinned)
  if (pinnedOption) {
    pinnedOption.icon = <Pin className="size-3.5 shrink-0" />
  } else if (pinned) {
    options.push({
      value: pinned,
      label: t(
        'auto.components.settings.SettingsHostScopePicker.unavailable',
        '{{value0}} (unavailable)',
        {
          value0: pinned.slice(ENVIRONMENT_VALUE_PREFIX.length)
        }
      ),
      icon: <Pin className="size-3.5 shrink-0" />,
      disabled: true
    })
  }
  const updatePin = (next: string | null): void => {
    try {
      const saved = savePinnedSettingsHost(next, pinned)
      pin?.onChange(saved)
    } catch {
      toast.error(
        t(
          'auto.components.settings.SettingsHostScopePicker.pinFailed',
          'Could not save the Settings host preference.'
        )
      )
    }
  }
  const actions = []
  if (
    pin &&
    pinned !== value &&
    (!scopeEnvironmentId || (scope.available && selectedEnvironmentAvailable))
  ) {
    actions.push({
      key: 'pin-settings-host',
      label: t(
        'auto.components.settings.SettingsHostScopePicker.pin',
        'Pin this host for Settings'
      ),
      icon: <Pin className="size-4" />,
      onSelect: () => updatePin(value)
    })
  }
  if (pinned) {
    actions.push({
      key: 'unpin-settings-host',
      label:
        pinned === value
          ? t('auto.components.settings.SettingsHostScopePicker.unpin', 'Unpin this host')
          : t('auto.components.settings.SettingsHostScopePicker.clearPin', 'Clear host pin'),
      icon: <PinOff className="size-4" />,
      onSelect: () => updatePin(null)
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
        actions={actions}
        onValueChange={(next) => {
          const target = settingsHostFromValue(next)
          if (target) {
            onChoose(target)
          }
        }}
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
