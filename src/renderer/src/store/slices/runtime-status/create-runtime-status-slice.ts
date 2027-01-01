import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { notifyPairedServerChanged } from '@/lib/remote-pairing/paired-server-change'
import { NO_PAIRED_DEVICE_IDS } from './paired-device-id-slot'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import { knownRuntimeHostIds } from '@/runtime/hosts/known-runtime-host-ids'
import { createRuntimeEnvironmentStatusRetention } from './runtime-environment-status-retention'
import type { AppStoreGet } from '../../types'
import type { RuntimeStatusSlice, RuntimeStatusStoreSetState } from './runtime-status-types'
import { stageHostStatuses } from './host-status-transaction-draft'

import { lastVerifiedRuntimeStatus } from '#shared/remote-runtime/host-status/runtime-host-status'
import { runtimeEnvironmentStatusesEqual } from './runtime-environment-status-equality'
import {
  clearRecentRuntimeCompatibilityFailure,
  clearRuntimeCompatibilityCache
} from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { bumpProviderRuntimeSessionGeneration } from '@/runtime/hosts/observations/provider-runtime-context'
import { evictInstalledAgentSkillDiscoveryForRuntimeEnvironments } from '@/hooks/skills/discovery/installed-agent-skill-discovery'
import {
  dismissRuntimeDisconnectedToast,
  showRuntimeDisconnectedToast
} from './runtime-environment-disconnect-toast'
import { reconcileCatalogRows } from '#shared/collections/catalog-row-reconcile'
import {
  createRuntimeStatusHydration,
  createUnprobedRuntimeStatusProbe,
  listRuntimeEnvironmentsForDisplay
} from './runtime-status-hydration'
import { refreshRuntimeEnvironmentStatus } from './runtime-status-refresh'
import * as runtimeStatusConnectionGeneration from './runtime-status-connection-generation'
import { replayClientHostedBrowserCloseIntents } from '@/runtime/browser/closing/client-hosted-browser-close-intent-replay'
import {
  pairedTerminalTabCloseIntentStoreOf,
  reconcileWebSessionCloseReplaysWithCatalog
} from '@/runtime/web-session-tabs-sync/closing/web-session-close-replay'
import {
  ensureBrowserClientHostOnRuntimeContact,
  ensureBrowserClientHostsForRestoredPages,
  reclaimBrowserClientHostOnFirstContact
} from '@/runtime/browser/client-hosting/restored-client-hosted-browser-host-attach'
import {
  armClientHostedPagesForServerRestart,
  clearClientHostedPageRestartsForEnvironments
} from '@/diagnostics/telemetry/client-hosted-page-restart-telemetry'
import { applyRuntimeHostStatusSnapshot, snapshotOutrunsCatalog } from './runtime-status-snapshot'
import { refreshRuntimeEnvironmentCatalog } from '@/runtime/rpc/environment-revisions/runtime-environment-pairing-refresh'
import {
  classifyPeerReplacements,
  replacedRuntimeEnvironmentIds
} from './runtime-environment-peer-replacement'
import { isTeammateViewOwner } from '#shared/workspace/identity/teammate-view-owner-name'
import { isRelayedThroughAny } from '#shared/remote-runtime/relay/relayed-wsl-host-id'
import { relayedHostsOfRetiredMachines } from './relayed-hosts-of-retired-machines'
import { pruneRemovedHostFilters } from './retired-visible-workspace-hosts'

// Sequence numbers belong to one backend. A catalog read may still be holding its last push.
let backendGeneration = 0

export function disconnectBackendRuntimeHosts(set: RuntimeStatusStoreSetState): void {
  backendGeneration++
  const checkedAt = Date.now()
  set((state) => {
    const replacements = Array.from(state.runtimeStatusByEnvironmentId, ([id, entry]) => {
      const connectionGeneration =
        runtimeStatusConnectionGeneration.advanceRuntimeEnvironmentConnectionGeneration(id)
      return [
        id,
        { status: null, checkedAt, connectionGeneration, hostContactEpoch: entry.hostContactEpoch }
      ] as const
    })
    return replacements.length ? stageHostStatuses(state, replacements, {}) : state
  })
}

function haveSameIds(a: readonly { id: string }[], b: readonly { id: string }[]): boolean {
  return a.length === b.length && a.every((entry, index) => entry.id === b[index]?.id)
}

export const createRuntimeStatusSlice: (
  set: RuntimeStatusStoreSetState,
  get: AppStoreGet,
  store?: unknown
) => RuntimeStatusSlice = (set, get) => ({
  runtimeEnvironments: [],
  runtimeEnvironmentCatalogHydrated: false,
  runtimeEnvironmentCatalogSettled: false,
  runtimeStatusByEnvironmentId: new Map(),
  pairedDeviceIdByEnvironmentId: NO_PAIRED_DEVICE_IDS,
  removedRuntimeEnvironmentIds: new Set(),

  readRuntimeHostStatusSnapshots: async () => {
    try {
      const snapshots = await window.api.runtimeEnvironments.getStatusSnapshots()
      snapshots.forEach((snapshot) => get().applyRuntimeHostStatusSnapshot(snapshot))
    } catch (error) {
      console.error('Failed to read runtime host status:', error)
    }
  },

  setRuntimeEnvironments: (environments) => {
    const previousEnvironments = get().runtimeEnvironments
    const hadCatalog = get().runtimeEnvironmentCatalogHydrated
    const replacedEnvironmentIds = replacedRuntimeEnvironmentIds(previousEnvironments, environments)
    const peerReplacement = classifyPeerReplacements(
      previousEnvironments,
      environments,
      replacedEnvironmentIds
    )
    // Fence replaced-peer transports before publishing revisions; only proven same-host rotations may continue.
    replaceRuntimeEnvironmentRevisions(environments, peerReplacement)
    // Diff accumulated in-memory state so main-initiated removals reach the purge on the next list read (#8881).
    const nextIds = new Set(environments.map((environment) => environment.id))
    const removedIds = get()
      .runtimeEnvironments.map((environment) => environment.id)
      .filter((id) => !nextIds.has(id))
    // Read before this update clears their statuses: the hosts its removed machines relayed.
    const relayedRetired = relayedHostsOfRetiredMachines(get(), [
      ...removedIds,
      ...peerReplacement.retired
    ])
    set((s) => {
      const keep = new Set(environments.map((environment) => environment.id))
      const removedStatusIds = new Set<string>()
      for (const [id, entry] of s.runtimeStatusByEnvironmentId) {
        // A shared host's status follows its share, and a relayed WSL host's its machine's list.
        if (!keep.has(id) && !entry.snapshot?.sharedHost && !isRelayedThroughAny(id, keep)) {
          removedStatusIds.add(id)
          runtimeStatusConnectionGeneration.advanceRuntimeEnvironmentConnectionGeneration(id)
        }
      }
      for (const id of replacedEnvironmentIds) {
        if (s.runtimeStatusByEnvironmentId.has(id)) {
          removedStatusIds.add(id)
        }
        runtimeStatusConnectionGeneration.advanceRuntimeEnvironmentConnectionGeneration(id)
      }
      const statusesChanged = removedStatusIds.size > 0
      // Tombstone removed IDs, clearing re-added ones, to reject late catalog merges without mistaking pre-hydration absence for removal (#8881).
      const nextRemoved = new Set(s.removedRuntimeEnvironmentIds)
      let removedChanged = false
      for (const id of removedIds) {
        if (!nextRemoved.has(id)) {
          nextRemoved.add(id)
          removedChanged = true
        }
      }
      for (const id of nextIds) {
        if (nextRemoved.delete(id)) {
          removedChanged = true
        }
      }
      // IPC clones and endpoint redaction allocate equal rows; reconcile to preserve subscriber identity.
      const reconciled = reconcileCatalogRows(
        s.runtimeEnvironments,
        environments,
        (environment) => environment.id
      )
      const catalogUnchanged = reconciled === s.runtimeEnvironments
      if (
        catalogUnchanged &&
        s.runtimeEnvironmentCatalogHydrated &&
        s.runtimeEnvironmentCatalogSettled &&
        !statusesChanged &&
        !removedChanged
      ) {
        return s
      }
      const patch = {
        runtimeEnvironments: catalogUnchanged ? s.runtimeEnvironments : reconciled,
        runtimeEnvironmentCatalogHydrated: true,
        runtimeEnvironmentCatalogSettled: true,
        ...(removedChanged ? { removedRuntimeEnvironmentIds: nextRemoved } : {})
      }
      return statusesChanged
        ? stageHostStatuses(
            s,
            [...removedStatusIds].map((id) => [id, null] as const),
            patch
          )
        : patch
    })
    // A removed or replaced host's worker lineage must not nest a later host's rows.
    // So must those of the WSL hosts its removed machines relayed.
    const lineageRetired = [
      ...new Set([...removedIds, ...replacedEnvironmentIds, ...relayedRetired])
    ]
    for (const id of lineageRetired) {
      get().setRuntimeAgentOrchestrationByPaneKey?.({}, toRuntimeExecutionHostId(id))
    }
    get().forgetWslHostStatuses?.(removedIds)
    get().forgetRemoteServerUpdates?.(lineageRetired)
    get().invalidateWorkspaceSpaceForEnvironments?.(lineageRetired)
    // Prune removed environments’ agent/command caches; partial test stores may omit these slices.
    get().retainRuntimeDetectedAgents?.(environments.map((environment) => environment.id))
    get().retainRuntimeTerminalQuickCommands?.(environments.map((environment) => environment.id))
    // In Orca Web the "local" lists are the paired server's own.
    if (
      isPairedWebClientWindow() &&
      hadCatalog &&
      (replacedEnvironmentIds.length > 0 || !haveSameIds(previousEnvironments, environments))
    ) {
      get().clearLocalDetectedAgents?.()
      notifyPairedServerChanged()
      if (environments.length > 0) {
        void get().ensureNativeDetectedAgents?.()
      }
    }
    // A detached environment's mirrored SSH state must not outlive it.
    get().retainEnvironmentSshState?.(environments.map((environment) => environment.id))
    for (const id of replacedEnvironmentIds) {
      clearRuntimeCompatibilityCache(id)
      get().clearRuntimeDetectedAgents?.(id)
      get().markEnvironmentSshStateStale?.(id)
    }
    // Why: a same-id re-pair to another peer retires it as surely as a removal.
    const retiredEnvironmentIds = [
      ...new Set([...removedIds, ...peerReplacement.retired, ...relayedRetired])
    ]
    if (retiredEnvironmentIds.length > 0) {
      clearClientHostedPageRestartsForEnvironments(retiredEnvironmentIds)
      evictInstalledAgentSkillDiscoveryForRuntimeEnvironments(retiredEnvironmentIds)
      get().purgeStaleRuntimeHostState?.(retiredEnvironmentIds)
      get().forgetAgentCliUpdateHosts?.(retiredEnvironmentIds)
      get().clearHostWorkspaceStatuses?.(retiredEnvironmentIds)
      // Removed only: a re-paired host is still listed, and its saved filter entries still mean it.
      pruneRemovedHostFilters(get, set, removedIds)
      retiredEnvironmentIds.forEach(dismissRuntimeDisconnectedToast)
    }
    reconcileWebSessionCloseReplaysWithCatalog(pairedTerminalTabCloseIntentStoreOf(get), {
      listed: knownRuntimeHostIds(nextIds),
      ...peerReplacement
    })
  },

  applyRuntimeHostStatusSnapshot: (snapshot) => {
    if (snapshot.sharedHost && isTeammateViewOwner(snapshot.environmentId)) {
      return
    }
    const apply = (): void =>
      applyRuntimeHostStatusSnapshot(snapshot, get(), (entry) => {
        set((s) => stageHostStatuses(s, [[snapshot.environmentId, entry]], {}))
      })
    if (snapshotOutrunsCatalog(snapshot, get())) {
      // Applied once after the re-read; a catalog that is still behind drops it as before.
      const generation = backendGeneration
      void refreshRuntimeEnvironmentCatalog().then(() => {
        if (generation === backendGeneration) {
          apply()
        }
      })
      return
    }
    apply()
  },

  setRuntimeEnvironmentStatus: (environmentId, status, options) => {
    const previous = get().runtimeStatusByEnvironmentId.get(environmentId)
    if (previous?.snapshot && !status.snapshot) {
      return
    }
    const previousVerifiedStatus = lastVerifiedRuntimeStatus(previous)
    const pairedDeviceId = status.status?.pairedDeviceId?.trim()
    // Changed runtime ID means restart: reattach to return our client-hosted browsers to the replacement runtime.
    const runtimeRestarted = Boolean(
      status.status !== null &&
      previousVerifiedStatus != null &&
      previousVerifiedStatus.runtimeId !== status.status.runtimeId
    )
    // An outage past the browser-host lease grace drops this desktop's hosting, so regained contact
    // must re-claim it just like a restart does.
    const contactRegained = previous?.status === null && status.status !== null
    const firstContact = previous === undefined && status.status !== null
    // Reachable status clears offline compatibility failures before reuse-flagged refetches can pin them.
    if (status.status !== null) {
      clearRecentRuntimeCompatibilityFailure(environmentId, status.status)
    }
    set((s) => {
      const sessionEnded = status.status === null && previous?.status != null
      // A reachable answer where we held none (never asked, or recorded unreachable) or
      // where the runtime id moved starts a runtime session.
      const runtimeSessionStarted =
        status.status !== null &&
        (previousVerifiedStatus == null ||
          previousVerifiedStatus.runtimeId !== status.status.runtimeId)
      // First publication has no prior connection; advancing its fence would discard same-connection startup scans (#19241).
      const connectionChanged = previous !== undefined && runtimeSessionStarted
      const activeEnvironmentId = s.settings?.activeRuntimeEnvironmentId?.trim()
      const connectionGeneration = connectionChanged
        ? runtimeStatusConnectionGeneration.advanceRuntimeEnvironmentConnectionGeneration(
            environmentId
          )
        : (previous?.connectionGeneration ??
          status.connectionGeneration ??
          runtimeStatusConnectionGeneration.getRuntimeEnvironmentConnectionGeneration(
            environmentId
          ))
      // Same-runtime recovery preserves mirror generation; advance a separate epoch to reinstall streams that ended with transport loss.
      const hostContactEpoch =
        (previous?.hostContactEpoch ?? status.hostContactEpoch ?? 0) + (contactRegained ? 1 : 0)
      // Provider readiness tracks session start, including first publication, rather than connection changes alone.
      if (activeEnvironmentId === environmentId && (sessionEnded || runtimeSessionStarted)) {
        bumpProviderRuntimeSessionGeneration()
      }
      const nextEntry = { ...status, connectionGeneration, hostContactEpoch }
      runtimeStatusConnectionGeneration.recordRuntimeEnvironmentRuntimeId(
        environmentId,
        status.status?.runtimeId
      )
      const currentEntry = s.runtimeStatusByEnvironmentId.get(environmentId)
      // Preserve map identity for unchanged probes; real status/counter transitions still publish.
      const statusUnchanged = Boolean(
        currentEntry && runtimeEnvironmentStatusesEqual(currentEntry, nextEntry)
      )
      const environmentIndex = pairedDeviceId
        ? s.runtimeEnvironments.findIndex((environment) => environment.id === environmentId)
        : -1
      const runtimeEnvironments =
        environmentIndex >= 0 &&
        s.runtimeEnvironments[environmentIndex].pairedDeviceId !== pairedDeviceId
          ? s.runtimeEnvironments.map((environment, index) =>
              index === environmentIndex ? { ...environment, pairedDeviceId } : environment
            )
          : s.runtimeEnvironments
      const environmentsChanged = runtimeEnvironments !== s.runtimeEnvironments
      if (statusUnchanged && !environmentsChanged) {
        return s
      }
      const patch = environmentsChanged ? { runtimeEnvironments } : {}
      return statusUnchanged ? patch : stageHostStatuses(s, [[environmentId, nextEntry]], patch)
    })
    if (runtimeRestarted) {
      armClientHostedPagesForServerRestart(environmentId, get().remoteBrowserPageHandlesByPageId)
    }
    if (runtimeRestarted || contactRegained) {
      void ensureBrowserClientHostOnRuntimeContact(get(), environmentId)
    } else if (firstContact) {
      reclaimBrowserClientHostOnFirstContact(get(), environmentId)
    }
    if (options?.suppressDisconnectToast) {
      dismissRuntimeDisconnectedToast(environmentId)
    } else if (contactRegained) {
      dismissRuntimeDisconnectedToast(environmentId)
    } else if (previous && previous.status !== null && status.status === null) {
      showRuntimeDisconnectedToast(environmentId, get)
    }
  },

  ...createRuntimeEnvironmentStatusRetention(set, get),

  refreshRuntimeEnvironmentStatus: (environmentId, timeoutMs = 10_000, options) =>
    refreshRuntimeEnvironmentStatus(
      environmentId,
      timeoutMs,
      options?.force === true,
      (entry) => {
        get().setRuntimeEnvironmentStatus(environmentId, entry)
        if (entry.status) {
          // Early hydration may precede reachability; restored client pages need this desktop to attach as host.
          void ensureBrowserClientHostsForRestoredPages(get())
          // Replay closes missed during downtime before restored runtime records can reopen those tabs.
          void replayClientHostedBrowserCloseIntents(environmentId, get())
        }
      },
      (snapshot) => get().applyRuntimeHostStatusSnapshot(snapshot)
    ),

  hydrateRuntimeEnvironmentStatuses: createRuntimeStatusHydration({
    listEnvironments: () => listRuntimeEnvironmentsForDisplay(get),
    getCurrentEnvironments: () => get().runtimeEnvironments,
    publishEnvironments: (environments) => get().setRuntimeEnvironments(environments),
    refreshEnvironmentStatus: (environmentId) =>
      get().refreshRuntimeEnvironmentStatus(environmentId),
    // Why: failed reads release catalog waiters without claiming routing is safe.
    markCatalogSettled: () => set({ runtimeEnvironmentCatalogSettled: true })
  }),

  probeUnprobedRuntimeEnvironments: createUnprobedRuntimeStatusProbe({
    getCurrentEnvironments: () => get().runtimeEnvironments,
    getStatuses: () => get().runtimeStatusByEnvironmentId,
    refreshEnvironmentStatus: (environmentId) =>
      get().refreshRuntimeEnvironmentStatus(environmentId)
  })
})
