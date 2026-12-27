import { useMemo } from 'react'
import { usePublishedMachineName } from '@/components/machine-identity/use-published-machine-name'
import { useShallow } from '@/store/shallow'
import { visibleAccountHostId } from '@/lib/workspace/ownership/visible-account-surface'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import { translateLocalExecutionHostLabel } from '@/runtime/hosts/display/execution-host-label'
import { getHostSettingOverride } from '../../../../../shared/execution-host/host-setting-overrides'
import type { AppState } from '@/store/types'
import {
  isDisconnectedRuntimeHostState,
  runtimeHostConnectionStateForEntry
} from '@/runtime/hosts/connections/runtime-host-connection-state'
import { useRuntimeStatusByEnvironmentId } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { runtimeHostStatusEntry } from '@/store/slices/runtime-status/views/runtime-host-status-entry'
import { useAppStore } from '../../../store/index'
import { useAppStoreFields, useAppStoreKey, useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import {
  LOCAL_EXECUTION_HOST_ID,
  isUnresolvedOwnerHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'

/** Which machine's usage the status bar shows. */
export type UsageMachineView = {
  /** A saved pick still in the catalog; null follows the focused workspace. */
  pickedHostId: ExecutionHostId | null
  /** The focused workspace's machine; null while its owner is unproven. */
  followHostId: ExecutionHostId | null
  followLabel: string | null
  shownHostId: ExecutionHostId | null
  shownLabel: string | null
  /** True when Orca knows a machine besides this computer, so a pick is possible. */
  hasOtherMachines: boolean
}

export type UsageMachineOption = {
  hostId: ExecutionHostId
  label: string
  unreachable: boolean
}

/** Prefer this computer's own name over a generic label. */
export function selectUsageMachineLabel(
  state: AppState,
  hostId: ExecutionHostId,
  localName?: string | null
): string {
  if (hostId !== LOCAL_EXECUTION_HOST_ID) {
    return selectExecutionHostDisplayLabel(state, hostId)
  }
  return selectLocalMachineLabel(state.settings, localName)
}

function selectLocalMachineLabel(
  settings: AppState['settings'],
  localName?: string | null
): string {
  const override = settings
    ? getHostSettingOverride(settings, LOCAL_EXECUTION_HOST_ID, 'displayLabel')
    : undefined
  return (
    override ||
    settings?.machineName?.trim() ||
    localName ||
    translateLocalExecutionHostLabel('This computer')
  )
}

/** `withLabels` false skips the label selectors, for an always-mounted caller that needs only ids. */
export function useUsageMachine(withLabels = true): UsageMachineView {
  const pickedHostId = useAppStoreFields(['usageMachine', 'runtimeEnvironments'], (s) => {
    const saved = s.usageMachine
    if (!saved || saved === LOCAL_EXECUTION_HOST_ID) {
      return saved
    }
    // Why: a removed machine is ignored, not rewritten, so re-adding it restores the pick.
    return s.runtimeEnvironments.some(
      (environment) => toRuntimeExecutionHostId(environment.id) === saved
    )
      ? saved
      : null
  })
  const followHostId = useAppStore((s) => {
    const hostId = visibleAccountHostId(s)
    // Why: no focused workspace means this computer, as useActiveAccountOwner's fallback.
    if (hostId === undefined) {
      return LOCAL_EXECUTION_HOST_ID
    }
    return hostId && !isUnresolvedOwnerHostId(hostId) ? hostId : null
  })
  const shownHostId = pickedHostId ?? followHostId
  const hasOtherMachines = useAppStoreKey(
    'runtimeEnvironments',
    (runtimeEnvironments) => runtimeEnvironments.length > 0
  )
  const needsName = useAppStoreKey(
    'settings',
    (settings) =>
      withLabels &&
      (hasOtherMachines || pickedHostId !== null) &&
      !settings?.machineName?.trim() &&
      !getHostSettingOverride(settings, LOCAL_EXECUTION_HOST_ID, 'displayLabel')
  )
  const localName = usePublishedMachineName('', needsName)
  const followLabel = useAppStore((s) =>
    withLabels && followHostId ? selectUsageMachineLabel(s, followHostId, localName) : null
  )
  const shownLabel = useAppStore((s) =>
    withLabels && shownHostId ? selectUsageMachineLabel(s, shownHostId, localName) : null
  )
  return useMemo(
    () => ({ pickedHostId, followHostId, followLabel, shownHostId, shownLabel, hasOtherMachines }),
    [pickedHostId, followHostId, followLabel, shownHostId, shownLabel, hasOtherMachines]
  )
}

export function useLocalMachineLabel(enabled: boolean): string {
  const needsName = useAppStoreKeyWhen(
    enabled,
    'settings',
    (settings) =>
      !settings?.machineName?.trim() &&
      !getHostSettingOverride(settings, LOCAL_EXECUTION_HOST_ID, 'displayLabel'),
    false
  )
  const localName = usePublishedMachineName('', needsName)
  return useAppStoreKeyWhen(
    enabled,
    'settings',
    (settings) => selectLocalMachineLabel(settings, localName),
    ''
  )
}

/** Local machine first, then each Orca server; unreachable remotes stay listed if pinned or active. */
export function useUsageMachineOptions(
  pickedHostId: ExecutionHostId | null,
  followHostId: ExecutionHostId | null = null
): UsageMachineOption[] {
  const environmentIds = useAppStoreFields(
    ['runtimeEnvironments'],
    useShallow((s) => s.runtimeEnvironments.map((environment) => environment.id))
  )
  const needsName = useAppStoreKey(
    'settings',
    (settings) =>
      !settings?.machineName?.trim() &&
      !getHostSettingOverride(settings, LOCAL_EXECUTION_HOST_ID, 'displayLabel')
  )
  const localName = usePublishedMachineName('', needsName)
  const hostIds = useMemo<ExecutionHostId[]>(
    () => [LOCAL_EXECUTION_HOST_ID, ...environmentIds.map(toRuntimeExecutionHostId)],
    [environmentIds]
  )
  const labels = useAppStore(
    useShallow((s) => hostIds.map((hostId) => selectUsageMachineLabel(s, hostId, localName)))
  )
  const statuses = useRuntimeStatusByEnvironmentId()
  return useMemo(
    () =>
      hostIds.flatMap((hostId, index) => {
        const environmentId = environmentIds[index - 1]
        const unreachable =
          environmentId !== undefined &&
          isDisconnectedRuntimeHostState(
            runtimeHostConnectionStateForEntry(runtimeHostStatusEntry(statuses, environmentId))
          )
        return unreachable && hostId !== pickedHostId && hostId !== followHostId
          ? []
          : [{ hostId, label: labels[index] ?? hostId, unreachable }]
      }),
    [hostIds, environmentIds, labels, statuses, pickedHostId, followHostId]
  )
}
