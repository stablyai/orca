import {
  selectWslHostEnvironmentUnavailableReason,
  type WslHostUnavailableReason
} from './wsl-host-connect-gate'
import { parseExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { isWslHostRuntimeEnvironment } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import {
  workspaceOwnerHostId,
  workspaceRowOwnerKeys
} from '@/lib/workspace/ownership/workspace-row-owner-host'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import type { AppState } from '@/store/types'

export {
  selectWslHostEnvironmentUnavailableReason,
  type WslHostUnavailableReason
} from './wsl-host-connect-gate'

const availabilityKeys = [
  ...workspaceRowOwnerKeys,
  'runtimeEnvironments',
  'wslHostServerFiles',
  'wslBridgeOffline',
  'settings'
] as const

export function selectWslHostUnavailableReason(
  state: Pick<AppState, (typeof availabilityKeys)[number]>,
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
  return useAppStoreFieldsWhen(
    Boolean(worktreeId),
    availabilityKeys,
    (state) => selectWslHostUnavailableReason(state, worktreeId),
    null
  )
}
