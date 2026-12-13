import {
  selectWslHostEnvironmentUnavailableReason,
  type WslHostUnavailableReason
} from './wsl-host-connect-gate'
import { parseExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { isWslHostRuntimeEnvironment } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { workspaceOwnerHostId } from '@/lib/workspace/ownership/workspace-row-owner-host'
import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'

export {
  selectWslHostEnvironmentUnavailableReason,
  type WslHostUnavailableReason
} from './wsl-host-connect-gate'

export function selectWslHostUnavailableReason(
  state: AppState,
  worktreeId: string | null | undefined
): WslHostUnavailableReason | null {
  // Why first: every terminal and explorer subscribes, and most profiles have no WSL host.
  if (!worktreeId || !state.runtimeEnvironments.some(isWslHostRuntimeEnvironment)) {
    return null
  }
  const host = parseExecutionHostId(workspaceOwnerHostId(state, worktreeId))
  const environment =
    host?.kind === 'runtime'
      ? state.runtimeEnvironments.find((candidate) => candidate.id === host.environmentId)
      : undefined
  if (!environment || !isWslHostRuntimeEnvironment(environment)) {
    return null
  }
  return selectWslHostEnvironmentUnavailableReason(state)
}

export function useWslHostUnavailableReason(
  worktreeId: string | null | undefined
): WslHostUnavailableReason | null {
  return useAppStore((state) => selectWslHostUnavailableReason(state, worktreeId))
}
