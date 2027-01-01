import { useEffect, useMemo, useState } from 'react'
import { useShallow } from '@/store/shallow'
import { visibleAccountHostId } from '@/lib/workspace/ownership/visible-account-surface'
import {
  EXECUTION_HOST_LABEL_FIELDS,
  selectExecutionHostDisplayLabel
} from '@/runtime/hosts/display/execution-host-display-label'
import { translateLocalExecutionHostLabel } from '@/runtime/hosts/display/execution-host-label'
import { getHostSettingOverride } from '#shared/execution-host/host-setting-overrides'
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
} from '#shared/execution-host/execution-host'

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

type UsageMachineOption = {
  hostId: ExecutionHostId
  label: string
  unreachable: boolean
}

let cachedLocalHostname: string | null = null
let pendingLocalHostname: Promise<string> | null = null

function loadLocalHostname(): Promise<string> {
  if (cachedLocalHostname !== null) {
    return Promise.resolve(cachedLocalHostname)
  }
  if (!pendingLocalHostname) {
    const read = typeof window !== 'undefined' ? window.api?.app?.getLocalHostname : undefined
    pendingLocalHostname = read
      ? read()
          .then((name) => {
            cachedLocalHostname = name?.trim() ?? ''
            return cachedLocalHostname
          })
          .catch(() => {
            cachedLocalHostname = ''
            return ''
          })
      : Promise.resolve('')
  }
  return pendingLocalHostname
}

function useLocalHostname(enabled: boolean): string {
  const [hostname, setHostname] = useState(() => cachedLocalHostname ?? '')
  useEffect(() => {
    if (!enabled || cachedLocalHostname !== null) {
      return
    }
    let active = true
    void loadLocalHostname().then((resolved) => {
      if (active) {
        setHostname(resolved)
      }
    })
    return () => {
      active = false
    }
  }, [enabled])
  return cachedLocalHostname ?? hostname
}

/** Prefer the real local machine name over a generic label; fall back cleanly on web. */
export function selectUsageMachineLabel(
  state: Pick<AppState, (typeof EXECUTION_HOST_LABEL_FIELDS)[number]>,
  hostId: ExecutionHostId,
  localHostname?: string
): string {
  if (hostId !== LOCAL_EXECUTION_HOST_ID) {
    return selectExecutionHostDisplayLabel(state, hostId)
  }
  return selectLocalMachineLabel(state.settings, localHostname)
}

function selectLocalMachineLabel(settings: AppState['settings'], localHostname?: string): string {
  const override = settings
    ? getHostSettingOverride(settings, LOCAL_EXECUTION_HOST_ID, 'displayLabel')
    : undefined
  const configured = settings?.machineName?.trim()
  const host = localHostname?.trim().replace(/\.local$/i, '')
  return override || configured || host || translateLocalExecutionHostLabel('Local')
}

/** `withLabels` false skips the label selectors, for an always-mounted caller that needs only ids. */
export function useUsageMachine(withLabels = true, followFocusedOwner = false): UsageMachineView {
  const savedHostId = useAppStoreFields(['usageMachine', 'runtimeEnvironments'], (s) => {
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
  const pickedHostId = followFocusedOwner ? null : savedHostId
  const followHostId = useAppStore((s) => {
    const hostId = visibleAccountHostId(s)
    // Why: no focused workspace means this computer, as useActiveAccountOwner's fallback.
    if (hostId === undefined) {
      return LOCAL_EXECUTION_HOST_ID
    }
    return hostId && !isUnresolvedOwnerHostId(hostId) ? hostId : null
  })
  const shownHostId = pickedHostId ?? followHostId
  const knownOtherMachines = useAppStoreKey(
    'runtimeEnvironments',
    (runtimeEnvironments) => runtimeEnvironments.length > 0
  )
  const hasOtherMachines = !followFocusedOwner && knownOtherMachines
  const needsHostname = useAppStoreKey(
    'settings',
    (settings) =>
      withLabels &&
      (hasOtherMachines || pickedHostId !== null) &&
      !settings?.machineName?.trim() &&
      !getHostSettingOverride(settings, LOCAL_EXECUTION_HOST_ID, 'displayLabel')
  )
  const localHostname = useLocalHostname(needsHostname)
  const followLabel = useAppStore((s) =>
    withLabels && followHostId ? selectUsageMachineLabel(s, followHostId, localHostname) : null
  )
  const shownLabel = useAppStore((s) =>
    withLabels && shownHostId ? selectUsageMachineLabel(s, shownHostId, localHostname) : null
  )
  return useMemo(
    () => ({ pickedHostId, followHostId, followLabel, shownHostId, shownLabel, hasOtherMachines }),
    [pickedHostId, followHostId, followLabel, shownHostId, shownLabel, hasOtherMachines]
  )
}

export function useLocalMachineLabel(enabled: boolean): string {
  const needsHostname = useAppStoreKeyWhen(
    enabled,
    'settings',
    (settings) =>
      !settings?.machineName?.trim() &&
      !getHostSettingOverride(settings, LOCAL_EXECUTION_HOST_ID, 'displayLabel'),
    false
  )
  const localHostname = useLocalHostname(needsHostname)
  return useAppStoreKeyWhen(
    enabled,
    'settings',
    (settings) => selectLocalMachineLabel(settings, localHostname),
    ''
  )
}

export type MachineLabel = {
  hostId: ExecutionHostId
  /** Null for this computer. */
  environmentId: string | null
  label: string
}

/** This computer, then every Orca server whether or not it answers. */
export function useMachineLabels(): MachineLabel[] {
  const environmentIds = useAppStoreFields(
    ['runtimeEnvironments'],
    useShallow((s) => s.runtimeEnvironments.map((environment) => environment.id))
  )
  const needsHostname = useAppStoreKey(
    'settings',
    (settings) =>
      !settings?.machineName?.trim() &&
      !getHostSettingOverride(settings, LOCAL_EXECUTION_HOST_ID, 'displayLabel')
  )
  const localHostname = useLocalHostname(needsHostname)
  const hostIds = useMemo<ExecutionHostId[]>(
    () => [LOCAL_EXECUTION_HOST_ID, ...environmentIds.map(toRuntimeExecutionHostId)],
    [environmentIds]
  )
  const labels = useAppStoreFields(
    EXECUTION_HOST_LABEL_FIELDS,
    useShallow((s) => hostIds.map((hostId) => selectUsageMachineLabel(s, hostId, localHostname)))
  )
  return useMemo(
    () =>
      hostIds.map((hostId, index) => ({
        hostId,
        environmentId: environmentIds[index - 1] ?? null,
        label: labels[index] ?? hostId
      })),
    [hostIds, environmentIds, labels]
  )
}

/** Local machine first, then each Orca server; unreachable remotes stay listed if pinned or active. */
export function useUsageMachineOptions(
  pickedHostId: ExecutionHostId | null,
  followHostId: ExecutionHostId | null = null
): UsageMachineOption[] {
  const machines = useMachineLabels()
  const statuses = useRuntimeStatusByEnvironmentId()
  return useMemo(
    () =>
      machines.flatMap(({ hostId, environmentId, label }) => {
        const unreachable =
          environmentId !== null &&
          isDisconnectedRuntimeHostState(
            runtimeHostConnectionStateForEntry(runtimeHostStatusEntry(statuses, environmentId))
          )
        return unreachable && hostId !== pickedHostId && hostId !== followHostId
          ? []
          : [{ hostId, label, unreachable }]
      }),
    [machines, statuses, pickedHostId, followHostId]
  )
}
