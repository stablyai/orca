import { useMemo } from 'react'
import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import type { AppState } from '@/store/types'
import { deriveRunningAgentSendTargets } from '@/lib/agent-session/messaging/running-agent-targets'
import { selectSendApprovalGuardEnvironmentIds } from '@/runtime/hosts/capabilities/send-approval-guard-hosts'

export function readAgentSendTargetWorktreeId(
  state: AppState,
  statuses: RuntimeStatuses
): string | null {
  const mode = state.agentSendPopoverTargetMode
  if (!mode) {
    return null
  }
  const guarded = selectSendApprovalGuardEnvironmentIds(statuses)
  const targets = deriveRunningAgentSendTargets(
    {
      agentStatusByPaneKey: state.agentStatusByPaneKey,
      tabsByWorktree: state.tabsByWorktree,
      unifiedTabsByWorktree: state.unifiedTabsByWorktree,
      terminalLayoutsByTabId: state.terminalLayoutsByTabId,
      ptyIdsByTabId: state.ptyIdsByTabId,
      runtimePaneTitlesByTabId: state.runtimePaneTitlesByTabId,
      sendApprovalGuardEnvironmentIds: guarded
    },
    mode.worktreeId
  )
  return targets.some((target) => target.status === 'eligible') ? mode.worktreeId : null
}

function createAgentSendTargetSelector() {
  let prevMode: AppState['agentSendPopoverTargetMode']
  let prevEpoch = -1
  let prevStatus: AppState['agentStatusByPaneKey'] | undefined
  let prevTabs: AppState['tabsByWorktree'] | undefined
  let prevUnified: AppState['unifiedTabsByWorktree'] | undefined
  let prevLayouts: AppState['terminalLayoutsByTabId'] | undefined
  let prevPtys: AppState['ptyIdsByTabId'] | undefined
  let prevTitles: AppState['runtimePaneTitlesByTabId'] | undefined
  let prevGuarded: ReadonlySet<string> | undefined
  let prevResult: string | null = null

  return (state: AppState, statuses: RuntimeStatuses): string | null => {
    const mode = state.agentSendPopoverTargetMode
    if (!mode) {
      if (!prevMode) {
        return null
      }
      prevStatus = undefined
      prevTabs = undefined
      prevUnified = undefined
      prevLayouts = undefined
      prevPtys = undefined
      prevTitles = undefined
      prevGuarded = undefined
      prevMode = mode
      prevResult = null
      return null
    }
    const guarded = selectSendApprovalGuardEnvironmentIds(statuses)
    if (
      prevMode === mode &&
      prevEpoch === state.agentStatusEpoch &&
      prevStatus === state.agentStatusByPaneKey &&
      prevTabs === state.tabsByWorktree &&
      prevUnified === state.unifiedTabsByWorktree &&
      prevLayouts === state.terminalLayoutsByTabId &&
      prevPtys === state.ptyIdsByTabId &&
      prevTitles === state.runtimePaneTitlesByTabId &&
      prevGuarded === guarded
    ) {
      return prevResult
    }
    prevMode = mode
    prevEpoch = state.agentStatusEpoch
    prevStatus = state.agentStatusByPaneKey
    prevTabs = state.tabsByWorktree
    prevUnified = state.unifiedTabsByWorktree
    prevLayouts = state.terminalLayoutsByTabId
    prevPtys = state.ptyIdsByTabId
    prevTitles = state.runtimePaneTitlesByTabId
    prevGuarded = guarded
    prevResult = readAgentSendTargetWorktreeId(state, statuses)
    return prevResult
  }
}

// Force the picker’s target workspace visible only while a running agent there can receive the message.
export function useAgentSendTargetWorktreeId(): string | null {
  const selectTarget = useMemo(() => createAgentSendTargetSelector(), [])
  return useAppStoreWithHostStatuses(selectTarget)
}
