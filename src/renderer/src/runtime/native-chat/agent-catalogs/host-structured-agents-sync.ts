import { useEffect } from 'react'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { lastVerifiedRuntimeStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { useAppStore } from '@/store/index'
import { useAppStateViewActive } from '@/store/retained-views/app-state-view'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { useRuntimeHostStatusViewSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import {
  subscribeStoreWithStatuses,
  runtimeStatusSubscriptionsFor,
  type RuntimeStatuses
} from '@/store/slices/runtime-status/views/runtime-status-subscriptions'
import type { AppState } from '@/store/types'
import {
  forgetHostStructuredAgents,
  loadHostStructuredAgents,
  readHostStructuredAgentsForRuntime,
  retainHostStructuredAgents
} from './host-structured-agents'
import {
  ensureLocalRuntimeCapabilities,
  subscribeLocalRuntimeCapabilitiesKnown
} from '../../hosts/capabilities/local-runtime-capabilities'
import {
  localStructuredChatsInUse,
  newAgentLaunchesMayOpenChats
} from '../local-sessions/local-structured-chats'
import { onHostCustomAcpAgentsChanged } from '@/app-shell/ipc-events/runtime-events/runtime-client-events'

// Older hosts install structured storage just to answer; ask only with chats in use so unused profiles avoid that cost.
function launchesMayOpenChats(state: Pick<AppState, 'settings'>): boolean {
  return newAgentLaunchesMayOpenChats(state.settings)
}

async function syncLocalHost(settings: AppState['settings']): Promise<void> {
  // Custom ACP agents open only as chats, so defining one is using chats.
  const customAgents = (settings?.customAcpAgents?.length ?? 0) > 0
  if (!customAgents && !(await localStructuredChatsInUse(settings))) {
    return
  }
  void useAppStore.getState().ensureNativeDetectedAgents()
  await loadHostStructuredAgents(
    LOCAL_EXECUTION_HOST_ID,
    await ensureLocalRuntimeCapabilities(),
    null
  )
}

/** Re-reads a host's agents after its custom ACP agents were saved. */
export async function reloadHostStructuredAgents(
  target: RuntimeClientTarget = { kind: 'local' }
): Promise<void> {
  if (target.kind === 'local') {
    await loadHostStructuredAgents(
      LOCAL_EXECUTION_HOST_ID,
      await ensureLocalRuntimeCapabilities(),
      null,
      true
    )
    return
  }
  const status = lastVerifiedRuntimeStatus(readRuntimeStatuses().get(target.environmentId))
  if (status) {
    await loadHostStructuredAgents(
      toRuntimeExecutionHostId(target.environmentId),
      status.capabilities,
      status.runtimeId,
      true
    )
  }
}

function loadPairedHost(environmentId: string, statuses: RuntimeStatuses): void {
  const status = lastVerifiedRuntimeStatus(statuses.get(environmentId))
  if (status) {
    void loadHostStructuredAgents(
      toRuntimeExecutionHostId(environmentId),
      status.capabilities,
      status.runtimeId
    )
  }
}

function syncPairedHosts(statuses: RuntimeStatuses): void {
  const hostIds = new Set<string>([LOCAL_EXECUTION_HOST_ID])
  for (const environmentId of statuses.keys()) {
    hostIds.add(toRuntimeExecutionHostId(environmentId))
    loadPairedHost(environmentId, statuses)
  }
  retainHostStructuredAgents(hostIds)
}

/** Read registered agents when structured chat is in use and host capabilities arrive; paired runtime changes re-read. Local Chat | CLI choice and capability changes retry early unknown reads. Returns unsubscribe. */
export function installHostStructuredAgentsSync(): () => void {
  const initial = useAppStore.getState()
  const hostStatuses = runtimeStatusSubscriptionsFor(useAppStore)
  void syncLocalHost(initial.settings)
  if (launchesMayOpenChats(initial)) {
    syncPairedHosts(hostStatuses.readStatuses())
  }
  const stopLocal = subscribeLocalRuntimeCapabilitiesKnown(() => {
    if (!readHostStructuredAgentsForRuntime(LOCAL_EXECUTION_HOST_ID, null)) {
      void syncLocalHost(useAppStore.getState().settings)
    }
  })
  const stopStore = subscribeStoreWithStatuses(useAppStore, (state, previousState, statuses) => {
    if (state.settings === previousState.settings) {
      return
    }
    const chatsTurnedOn = launchesMayOpenChats(state) && !launchesMayOpenChats(previousState)
    // Hydration after an early capability probe still loads the saved custom agents.
    if (chatsTurnedOn || (!previousState.settings && state.settings)) {
      void syncLocalHost(state.settings)
    }
    if (chatsTurnedOn) {
      syncPairedHosts(statuses)
    }
    // Any window's save lands here, so every window re-reads which local agents are enabled; hydration is not a save.
    if (
      previousState.settings &&
      state.settings?.customAcpAgents !== previousState.settings.customAcpAgents
    ) {
      void reloadHostStructuredAgents()
    }
  })
  // A status write re-reads only the hosts it touched; an unpaired host is forgotten without loading the rest.
  const stopStatuses = hostStatuses.subscribeStatusChanges((change) => {
    if (change.deleted.size > 0) {
      forgetHostStructuredAgents([...change.deleted].map(toRuntimeExecutionHostId))
    }
    const state = useAppStore.getState()
    if (!launchesMayOpenChats(state)) {
      return
    }
    // Deleted ids have no status left, so loading them is a no-op.
    for (const environmentId of change.ids) {
      loadPairedHost(environmentId, hostStatuses.readStatuses())
    }
  })
  const stopRemoteAgents = onHostCustomAcpAgentsChanged((environmentId) => {
    void reloadHostStructuredAgents({ kind: 'environment', environmentId })
  })
  return () => {
    stopLocal()
    stopStatuses()
    stopStore()
    stopRemoteAgents()
  }
}

export function useHostStructuredAgentsSync(): void {
  useEffect(() => installHostStructuredAgentsSync(), [])
}

/** A visible chat needs its paired host's agents even when new agents open in terminals here. */
export function useVisibleChatHostAgents(
  target: RuntimeClientTarget,
  isVisible: boolean,
  sessionId: string
): void {
  const viewActive = useAppStateViewActive()
  const environmentId = target.kind === 'environment' ? target.environmentId : null
  // Not every status write: a refused read waits for new contact or the next chat shown.
  const contact = useRuntimeHostStatusViewSelector(
    environmentId,
    (entry) => `${lastVerifiedRuntimeStatus(entry)?.runtimeId}:${entry?.hostContactEpoch ?? 0}`
  )
  useEffect(() => {
    if (viewActive && isVisible && environmentId !== null) {
      loadPairedHost(environmentId, readRuntimeStatuses())
    }
  }, [contact, environmentId, isVisible, sessionId, viewActive])
}
