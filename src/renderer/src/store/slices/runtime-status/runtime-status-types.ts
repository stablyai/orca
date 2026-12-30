import type { PairedDeviceIds } from './paired-device-id-slot'
import type {
  RuntimeEnvironmentStatus,
  RuntimeHostStatusSnapshot
} from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import type { PublicKnownRuntimeEnvironment } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { AppState } from '../../types'

export type RuntimeStatusSlice = {
  readRuntimeHostStatusSnapshots: () => Promise<void>
  applyRuntimeHostStatusSnapshot: (snapshot: RuntimeHostStatusSnapshot) => void
  runtimeEnvironments: readonly PublicKnownRuntimeEnvironment[]
  runtimeEnvironmentCatalogHydrated: boolean
  runtimeEnvironmentCatalogSettled: boolean
  runtimeStatusByEnvironmentId: Map<string, RuntimeEnvironmentStatus>
  /** Effective paired device id per environment; health and transport writes keep its identity. */
  pairedDeviceIdByEnvironmentId: PairedDeviceIds
  removedRuntimeEnvironmentIds: ReadonlySet<string>
  setRuntimeEnvironments: (environments: readonly PublicKnownRuntimeEnvironment[]) => void
  setRuntimeEnvironmentStatus: (
    environmentId: string,
    status: RuntimeEnvironmentStatus,
    options?: { suppressDisconnectToast?: boolean }
  ) => void
  clearRuntimeEnvironmentStatus: (environmentId: string) => void
  retainRuntimeEnvironmentStatuses: (environmentIds: Iterable<string>) => void
  /** `force` is for a check the user asked for; background refreshes respect the host's failure backoff. */
  refreshRuntimeEnvironmentStatus: (
    environmentId: string,
    timeoutMs?: number,
    options?: { force?: true }
  ) => Promise<boolean>
  hydrateRuntimeEnvironmentStatuses: () => Promise<void>
  /** Probes listed hosts that have no status yet, once per pairing. */
  probeUnprobedRuntimeEnvironments: () => void
}

export type RuntimeStatusStoreState = RuntimeStatusSlice &
  Pick<
    AppState,
    'clientHostedBrowserCloseIntentsByEnvironment' | 'clearClientHostedBrowserCloseIntents'
  > &
  Partial<
    Pick<
      AppState,
      | 'settings'
      | 'remoteBrowserPageHandlesByPageId'
      | 'retainRuntimeDetectedAgents'
      | 'setRuntimeAgentOrchestrationByPaneKey'
      | 'retainRuntimeTerminalQuickCommands'
      | 'retainEnvironmentSshState'
      | 'clearRuntimeDetectedAgents'
      | 'clearLocalDetectedAgents'
      | 'ensureNativeDetectedAgents'
      | 'markEnvironmentSshStateStale'
      | 'purgeStaleRuntimeHostState'
      | 'forgetAgentCliUpdateHosts'
      | 'forgetRemoteServerUpdates'
      | 'forgetWslHostStatuses'
      | 'invalidateWorkspaceSpaceForEnvironments'
      | 'clearHostWorkspaceStatuses'
      | 'visibleWorkspaceHostIds'
      | 'workspaceHostScope'
      | 'agentsVisibleHostIds'
      | 'setAgentsVisibleHostIds'
      | 'botsVisibleHostIds'
      | 'setBotsVisibleHostIds'
      | 'pairedTerminalTabCloseIntentsByEnvironment'
      | 'recordPairedTerminalTabCloseIntent'
      | 'clearPairedTerminalTabCloseIntents'
    >
  >

export type RuntimeStatusStoreSetState = (
  partial:
    | Partial<RuntimeStatusStoreState>
    | ((state: RuntimeStatusStoreState) => Partial<RuntimeStatusStoreState>)
) => void
