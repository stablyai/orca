import {
  getHiddenExecutionHostIdSet,
  isExecutionHostHidden
} from '../../../../../shared/execution-host/hidden-remote-hosts'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { readRelayedWslHosts } from '../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import type { AppState } from '@/store/types'

export type HiddenHostsState = Pick<AppState, 'settings'> &
  Partial<Pick<AppState, 'runtimeEnvironments'>>

/** Pure reader for the effective hidden remote host set without importing the Zustand store. */
export function readHiddenExecutionHostIdSet(
  state: HiddenHostsState
): ReadonlySet<ExecutionHostId> {
  return getHiddenExecutionHostIdSet(state.settings, {
    runtimeEnvironments: state.runtimeEnvironments,
    relayedWslHosts: readRelayedWslHosts()
  })
}

export function isHostHiddenInState(
  state: HiddenHostsState,
  hostId: string | null | undefined
): boolean {
  return isExecutionHostHidden(hostId, readHiddenExecutionHostIdSet(state))
}
