import type { PublicKnownRuntimeEnvironment } from '../../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { toRuntimeExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { useTranslate } from '@/i18n/use-translate'
import { selectExecutionHostDisplayLabelOverride } from '@/runtime/hosts/display/execution-host-display-label'
import { useAppStoreFieldsWhen, useAppStoreKey } from '@/store/use-app-store-keys'
import { Button } from '../../../ui/button'
import { LOCAL_RUNTIME_VALUE, NO_RUNTIME_VALUE } from './runtime-environment-selection'

type RuntimeDefaultHostFallbackProps = {
  allowLocalRuntime: boolean
  activeValue: string
  environments: PublicKnownRuntimeEnvironment[]
  isBusy: boolean
  onUseThisComputer: (trigger: HTMLButtonElement) => void
}

/** Listed defaults show a Default tag on their row; this line covers a default the list omits. */
export function RuntimeDefaultHostFallback({
  allowLocalRuntime,
  activeValue,
  environments,
  isBusy,
  onUseThisComputer
}: RuntimeDefaultHostFallbackProps): React.JSX.Element | null {
  const t = useTranslate()
  const savedEnvironments = useAppStoreKey('runtimeEnvironments')
  // Before the catalog loads every saved id looks missing; say nothing until it settles.
  const catalogHydrated = useAppStoreKey('runtimeEnvironmentCatalogHydrated')
  const savedOverride = useAppStoreFieldsWhen(
    activeValue !== LOCAL_RUNTIME_VALUE && activeValue !== NO_RUNTIME_VALUE,
    ['settings', 'runtimeEnvironments', 'sshTargetLabels'],
    (state) =>
      selectExecutionHostDisplayLabelOverride(state, toRuntimeExecutionHostId(activeValue)),
    undefined
  )
  if (
    !catalogHydrated ||
    activeValue === LOCAL_RUNTIME_VALUE ||
    activeValue === NO_RUNTIME_VALUE ||
    environments.some((environment) => environment.id === activeValue)
  ) {
    return null
  }
  // Saved hosts the list filters out (such as WSL) keep their name; a missing id reads as unavailable.
  const saved = savedEnvironments.find((environment) => environment.id === activeValue)
  const name =
    (saved ? (savedOverride ?? saved.name) : undefined) ??
    t('auto.components.settings.SettingsHostScopePicker.unavailable', '{{value0}} (unavailable)', {
      value0: activeValue
    })
  const label = t(
    'auto.components.settings.serverList.defaultHostFallback',
    'New projects open on {{name}}',
    { name }
  )
  return (
    <p className="flex min-w-0 items-center gap-1 border-x border-transparent px-4 text-xs text-muted-foreground">
      <span className="min-w-0 truncate" title={label}>
        {label}
      </span>
      {allowLocalRuntime ? (
        <>
          <span aria-hidden>·</span>
          <Button
            type="button"
            variant="link-quiet"
            size="inlineText"
            className="shrink-0"
            disabled={isBusy}
            onClick={(event) => onUseThisComputer(event.currentTarget)}
          >
            {t('auto.components.settings.serverList.useThisComputer', 'Use this computer')}
          </Button>
        </>
      ) : null}
    </p>
  )
}
