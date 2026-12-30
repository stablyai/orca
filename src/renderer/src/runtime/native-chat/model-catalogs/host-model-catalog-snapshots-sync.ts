import { isRemovedRuntimeEnvironmentId } from '@/store/host-catalog/removed-runtime-host-rows'
import { useEffect } from 'react'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { lastVerifiedRuntimeStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  agentsWithSavedModelPick,
  HOST_MODEL_CATALOG_ACCOUNT_SETTINGS,
  hostReadsSavedModelCatalogsOnly
} from '../../../../../shared/agent-session/options/model-catalog/host-model-catalog-snapshot-rules'
import { optionCatalogAgent } from '#shared/agent-session/options/option-catalog-agent'
import { structuralValuesEqual } from '#shared/collections/structural-value-equality'
import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import {
  forgetHostModelCatalogSnapshots,
  hostModelCatalogSnapshotAgents,
  preloadHostModelCatalogSnapshots
} from './host-model-catalog-snapshots'
import {
  readHostStructuredAgentsForRuntime,
  subscribeHostStructuredAgents
} from '../agent-catalogs/host-structured-agents'
import {
  ensureLocalRuntimeCapabilities,
  readLocalRuntimeCapabilitiesOrUnknown,
  subscribeLocalRuntimeCapabilitiesKnown
} from '../../hosts/capabilities/local-runtime-capabilities'
import { localStructuredChatsInUse } from '../local-sessions/local-structured-chats'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { subscribeRuntimeHostContactRegained } from '../../hosts/connections/runtime-host-contact-regained'
import { subscribeAgentInventoryRefreshed } from '@/store/slices/agent-inventory/agent-inventory-refresh-events'
import {
  type RuntimeStatuses,
  subscribeStoreWithStatuses,
  runtimeStatusSubscriptionsFor
} from '@/store/slices/runtime-status/views/runtime-status-subscriptions'

const LOCAL = { kind: 'local' } as const

// The registered-agent list each host was last preloaded from; a new list preloads again.
const preloadedFrom = new Map<string, unknown>()

/** Preload every registered agent saved-only without starting CLIs. Wait for host registration; skip previously read unchanged lists unless again. */
function preloadRegisteredAgents(
  target: RuntimeClientTarget,
  executionHostId: string,
  runtimeId: string | null,
  again: boolean
): Promise<void> {
  const agents = readHostStructuredAgentsForRuntime(executionHostId, runtimeId)
  if (!agents || (!again && preloadedFrom.get(executionHostId) === agents)) {
    return Promise.resolve()
  }
  preloadedFrom.set(executionHostId, agents)
  return preloadHostModelCatalogSnapshots(
    target,
    agents.map((row) => row.agent),
    { savedOnly: true }
  )
}

/** `changed`: reload just these agents, whose answers were dropped; never read older runtimes for them because missing saved lists would start listing. */
async function preloadLocal(changed?: readonly string[]): Promise<void> {
  const { settings } = useAppStore.getState()
  if (!(await localStructuredChatsInUse(settings))) {
    return
  }
  const capabilities = await ensureLocalRuntimeCapabilities()
  if (hostReadsSavedModelCatalogsOnly(capabilities)) {
    if (!changed) {
      await preloadRegisteredAgents(LOCAL, LOCAL_EXECUTION_HOST_ID, null, false)
      return
    }
    const registered = readHostStructuredAgentsForRuntime(LOCAL_EXECUTION_HOST_ID, null) ?? []
    await preloadHostModelCatalogSnapshots(
      LOCAL,
      registered
        .map((row) => row.agent)
        .filter((agent) => changed.includes(optionCatalogAgent(agent))),
      { savedOnly: true }
    )
  } else if (capabilities && !changed) {
    await preloadHostModelCatalogSnapshots(
      LOCAL,
      agentsWithSavedModelPick(settings?.nativeChatSessionOptions)
    )
  }
}

const readStatuses = () => runtimeStatusSubscriptionsFor(useAppStore).readStatuses()

function pairedHostStatus(environmentId: string): RuntimeStatus | null {
  return lastVerifiedRuntimeStatus(readStatuses().get(environmentId))
}

/** A paired host's lists again after contact returns: every registered agent from a host that reads
 *  saved-only, else only the agents this client already had an answer for. */
function reloadPairedHost(environmentId: string): void {
  const target = { kind: 'environment', environmentId } as const
  const answered = hostModelCatalogSnapshotAgents(target)
  forgetHostModelCatalogSnapshots(target)
  const status = pairedHostStatus(environmentId)
  if (status && hostReadsSavedModelCatalogsOnly(status.capabilities)) {
    const executionHostId = toRuntimeExecutionHostId(environmentId)
    void preloadRegisteredAgents(target, executionHostId, status.runtimeId, true)
  } else {
    void preloadHostModelCatalogSnapshots(target, answered)
  }
}

/** Preloads each host whose registered agents arrived (or changed) since its last preload. */
function preloadHostsWithNewAgents(): void {
  if (hostReadsSavedModelCatalogsOnly(readLocalRuntimeCapabilitiesOrUnknown())) {
    void preloadRegisteredAgents(LOCAL, LOCAL_EXECUTION_HOST_ID, null, false)
  }
  for (const environmentId of readStatuses().keys()) {
    const executionHostId = toRuntimeExecutionHostId(environmentId)
    const status = pairedHostStatus(environmentId)
    if (!status || !hostReadsSavedModelCatalogsOnly(status.capabilities)) {
      continue
    }
    const target = { kind: 'environment', environmentId } as const
    void preloadRegisteredAgents(target, executionHostId, status.runtimeId, false)
  }
}

/** The agents whose lists an account, command or environment change makes stale. */
function agentsWithChangedLists(state: AppState, previous: AppState): string[] {
  const { settings } = state
  const before = previous.settings
  if (settings === before) {
    return []
  }
  const agents = new Set<string>()
  for (const key of HOST_MODEL_CATALOG_ACCOUNT_SETTINGS) {
    if (settings?.[key] === before?.[key]) {
      continue
    }
    if (key === 'agentDefaultEnv' || key === 'agentCmdOverrides') {
      const next = settings?.[key] ?? {}
      const last = before?.[key] ?? {}
      for (const [agent] of [...Object.entries(next), ...Object.entries(last)]) {
        if (!structuralValuesEqual(Reflect.get(next, agent), Reflect.get(last, agent))) {
          agents.add(optionCatalogAgent(agent))
        }
      }
    } else {
      agents.add(key.toLowerCase().includes('codex') ? 'codex' : 'claude')
    }
  }
  return [...agents]
}

/** Preload host-saved lists before chat pickers render, without starting CLIs: local after runtime/agent discovery, paired at connect/reconnect. Older hosts permit only saved-pick local agents or previously answered paired agents. Account/launch-setting changes invalidate and reload local lists. Returns unsubscribe. */
export function installHostModelCatalogSnapshotsSync(): () => void {
  void preloadLocal()
  const stopLocal = subscribeLocalRuntimeCapabilitiesKnown(() => void preloadLocal())
  const stopAgents = subscribeHostStructuredAgents(preloadHostsWithNewAgents)
  const stopInventoryRefreshed = subscribeAgentInventoryRefreshed((target) =>
    forgetHostModelCatalogSnapshots(target, undefined, {
      invalidateMenus: true,
      refreshChats: true
    })
  )
  const contactStops = new Map<string, () => void>()
  const watchHosts = (
    state: AppState,
    statuses: RuntimeStatuses,
    environmentIds: Iterable<string>
  ): void => {
    for (const environmentId of environmentIds) {
      if (
        statuses.has(environmentId) &&
        !isRemovedRuntimeEnvironmentId(environmentId, state.removedRuntimeEnvironmentIds) &&
        !contactStops.has(environmentId)
      ) {
        contactStops.set(
          environmentId,
          subscribeRuntimeHostContactRegained(environmentId, () => reloadPairedHost(environmentId))
        )
      }
    }
  }
  const watchPairedHosts = (state: AppState, statuses: RuntimeStatuses): void => {
    for (const [environmentId, stop] of contactStops) {
      if (isRemovedRuntimeEnvironmentId(environmentId, state.removedRuntimeEnvironmentIds)) {
        stop()
        contactStops.delete(environmentId)
        // A same-id re-add is a new host: its first status must not inherit these lists.
        forgetHostModelCatalogSnapshots({ kind: 'environment', environmentId }, undefined, {
          evictHost: true
        })
        preloadedFrom.delete(toRuntimeExecutionHostId(environmentId))
      }
    }
    watchHosts(state, statuses, statuses.keys())
  }
  watchPairedHosts(useAppStore.getState(), readStatuses())
  // A status write can only add hosts to watch, so it visits just the hosts it touched.
  const stopStatuses = runtimeStatusSubscriptionsFor(useAppStore).subscribeStatusChanges((change) =>
    watchHosts(useAppStore.getState(), readStatuses(), change.ids)
  )
  const stopStore = subscribeStoreWithStatuses(useAppStore, (state, previous, statuses) => {
    if (state.removedRuntimeEnvironmentIds !== previous.removedRuntimeEnvironmentIds) {
      watchPairedHosts(state, statuses)
    }
    const changed = agentsWithChangedLists(state, previous)
    if (changed.length) {
      forgetHostModelCatalogSnapshots(LOCAL, changed)
      void preloadLocal(changed)
    }
  })
  return () => {
    stopLocal()
    stopAgents()
    stopInventoryRefreshed()
    stopStatuses()
    stopStore()
    contactStops.forEach((stop) => stop())
    preloadedFrom.clear()
  }
}

export function useHostModelCatalogSnapshotsSync(): void {
  useEffect(() => installHostModelCatalogSnapshotsSync(), [])
}
