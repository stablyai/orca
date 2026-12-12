import { useMemo } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { visibleAccountHostId } from '@/lib/workspace/ownership/visible-account-surface'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import { translateLocalExecutionHostLabel } from '@/runtime/hosts/display/execution-host-label'
import type { AppState } from '@/store/types'
import {
  isDisconnectedRuntimeHostState,
  runtimeHostConnectionStateForEntry
} from '@/runtime/hosts/connections/runtime-host-connection-state'
import { useRuntimeStatusByEnvironmentId } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { runtimeHostStatusEntry } from '@/store/slices/runtime-status/views/runtime-host-status-entry'
import { useAppStore } from '../../../store/index'
import {
  LOCAL_EXECUTION_HOST_ID,
  isUnresolvedOwnerHostId,
  parseExecutionHostId,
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

/** "This computer" reads clearer than a platform name beside "Current workspace". */
export function selectUsageMachineLabel(state: AppState, hostId: ExecutionHostId): string {
  return hostId === LOCAL_EXECUTION_HOST_ID
    ? translateLocalExecutionHostLabel('This computer')
    : selectExecutionHostDisplayLabel(state, hostId)
}

export function useUsageMachine(): UsageMachineView {
  const pickedHostId = useAppStore((s) => {
    const saved = s.usageMachine
    if (!saved || saved === LOCAL_EXECUTION_HOST_ID) {
      return saved
    }
    // Why: a removed machine is ignored, not rewritten, so re-adding it restores the pick.
    const parsed = parseExecutionHostId(saved)
    return parsed?.kind === 'runtime' &&
      s.runtimeEnvironments.some((environment) => environment.id === parsed.environmentId)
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
  const followLabel = useAppStore((s) =>
    followHostId ? selectUsageMachineLabel(s, followHostId) : null
  )
  const shownLabel = useAppStore((s) =>
    shownHostId ? selectUsageMachineLabel(s, shownHostId) : null
  )
  const hasOtherMachines = useAppStore((s) => s.runtimeEnvironments.length > 0)
  return useMemo(
    () => ({ pickedHostId, followHostId, followLabel, shownHostId, shownLabel, hasOtherMachines }),
    [pickedHostId, followHostId, followLabel, shownHostId, shownLabel, hasOtherMachines]
  )
}

/** This computer, then each Orca server; an unreachable one only while it is the pick. */
export function useUsageMachineOptions(pickedHostId: ExecutionHostId | null): UsageMachineOption[] {
  const environmentIds = useAppStore(
    useShallow((s) => s.runtimeEnvironments.map((environment) => environment.id))
  )
  const hostIds = useMemo<ExecutionHostId[]>(
    () => [LOCAL_EXECUTION_HOST_ID, ...environmentIds.map(toRuntimeExecutionHostId)],
    [environmentIds]
  )
  const labels = useAppStore(
    useShallow((s) => hostIds.map((hostId) => selectUsageMachineLabel(s, hostId)))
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
        return unreachable && hostId !== pickedHostId
          ? []
          : [{ hostId, label: labels[index] ?? hostId, unreachable }]
      }),
    [hostIds, environmentIds, labels, statuses, pickedHostId]
  )
}
