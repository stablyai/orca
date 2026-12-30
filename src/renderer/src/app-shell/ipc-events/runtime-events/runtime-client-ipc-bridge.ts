import {
  registerLinearLinkedIssueRefresh,
  refreshDefaultLinkedLinearIssue
} from '@/lib/work-items/linear/linear-linked-issue-refresh'
import { enqueueTerminalSideEffectBatch } from '@/components/terminal-pane/pty-transport/output/terminal-side-effect-facts-handler'
import { emitAutomationsChangedWindowEvent } from '@/components/automations/events/automations-changed-window-event'
import { parseRelayedWslHostEnvironmentId } from '#shared/remote-runtime/relay/relayed-wsl-host-id'
import { emitPairedBotsChanged } from '@/lib/bot-host-listing'
import { readBotChangeScopeWithItems } from '../../../../../shared/bots/core/bot-change-scope'
import { emitRuntimeClientWindowEvent } from './runtime-client-window-events'
import { applyHostWorkspaceRowEvent } from '@/app-shell/ipc-events/workspace-catalog/worktree-metadata-set-events'
import { applyNativeChatLaunchDraftResolved } from '@/runtime/native-chat/launch-drafts/native-chat-launch-draft-runtime-resolution'
import { getRuntimeEnvironmentRevision } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import {
  refreshRuntimeEnvironmentCatalog,
  setRuntimeEnvironmentCatalogSource
} from '@/runtime/rpc/environment-revisions/runtime-environment-pairing-refresh'
import {
  applyRuntimeEnvironmentSshStateChanged,
  hydrateRuntimeEnvironmentSshState
} from '@/runtime/hosts/ssh/runtime-environment-ssh-state'
import { subscribeRuntimeClientEvents } from '@/app-shell/ipc-events/runtime-events/runtime-client-events'
import { hostsBrowserPagesFor } from '@/runtime/browser/client-hosting/browser-client-host-request-answer'
import { toClientPaneKey } from '@/runtime/activity-marks/activity-mark-client-pane-key'
import { parseRemoteRuntimePtyId } from '#shared/remote-runtime/remote-runtime-pty-id'
import type { TerminalSideEffectBatch } from '#shared/terminal/output/terminal-side-effect-facts'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { getEnvironmentSshStateGeneration } from '@/store/slices/ssh/runtime-environment-ssh'
import { listRuntimeEnvironmentsForDisplay } from '@/store/slices/runtime-status/runtime-status-hydration'
import { getRuntimeEnvironmentConnectionGeneration } from '@/store/slices/runtime-status/runtime-status-connection-generation'
import {
  getRepoExecutionHostId,
  toRuntimeExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { RuntimeClientEvent } from '../../../../../shared/remote-runtime/session-graph/runtime-client-events'
import { navigationTargetsClients } from '../../../../../shared/remote-runtime/session-graph/runtime-navigation'
import {
  readRuntimeStatuses,
  subscribeAppStoreWithStatuses
} from '@/store/slices/runtime-status/views/runtime-status-owner'
import { useAppStore } from '@/store/index'
import { appStoreActions } from '@/store/actions'
import {
  isDefaultBrowserProfileUnverified,
  noteBrowserProfileChange
} from '@/store/slices/browser/hosts/browser-host-state'
import { invalidateRemoteWorktreeLineage } from '@/store/slices/worktrees/metadata/worktree-lineage-readiness'
import {
  adoptFromEndpoint,
  type OwnedWorktreeEvent
} from '@/store/host-catalog/endpoint-catalog-adoption'
import { createRuntimeClientEventsSync } from './runtime-client-events-sync'
import { createRuntimeProjectCatalogRefreshScheduler } from '@/app-shell/ipc-events/workspace-catalog/runtime-project-catalog-refresh'
import { createRuntimeProjectRefreshScheduler } from '@/hooks/ipc-events/workspace-catalog/runtime-project-refresh-scheduler'
import {
  buildRuntimeClientEventEnvironmentKey,
  createRuntimeEnvironmentStoreSyncSubscriber,
  getReachableRuntimeEnvironmentIds,
  getRuntimeClientEventEnvironmentIds,
  invalidateRuntimeClientEventReplay,
  pickRuntimeEnvironmentSyncState,
  runtimeEnvironmentSyncWrites
} from './runtime-environment-subscription-selection'
import type { WorktreeEventRuntime } from '@/app-shell/ipc-events/workspace-catalog/worktree-event-runtime'
import {
  noteOrchestrationSessionWorkersChanged,
  rereadOrchestrationSessionWorkersOnStreamReady
} from '@/lib/orchestration-session-workers'
import { readPublishedSortOrders } from '@/store/slices/worktrees/listing/worktree-sort-order-patch'
import { pipelineTrust } from '@/runtime/pipelines/pipeline-trust-request'
import {
  catchUpHostAfterGap,
  createRelayedStreamFollower,
  refreshStreamHostStatus,
  syncStreamsOnRelayedWslHostLists
} from './relayed-wsl-host-client-events'

const readSyncState = () =>
  pickRuntimeEnvironmentSyncState(useAppStore.getState(), readRuntimeStatuses())

/** Panes here know a host terminal by its handle, not the host's PTY id; the pane key is what both sides share. */
function clientPtyIdOf(batch: TerminalSideEffectBatch, environmentId: string): string | null {
  const pane = parsePaneKey(toClientPaneKey(batch.paneKey ?? ''))
  if (!pane) {
    return null
  }
  const layout = useAppStore.getState().terminalLayoutsByTabId[pane.tabId]
  const ptyId = layout?.ptyIdsByLeafId?.[pane.leafId]
  return ptyId && parseRemoteRuntimePtyId(ptyId)?.environmentId === environmentId ? ptyId : null
}

export function registerRuntimeClientIpcBridge(
  unsubs: (() => void)[],
  worktreeRuntime: WorktreeEventRuntime
): () => void {
  const { worktreeChangeRefreshQueue, activateNotifiedWorktree } = worktreeRuntime
  const linearRefresh = registerLinearLinkedIssueRefresh(unsubs)
  let stopped = false
  unsubs.push(() => {
    stopped = true
  })
  const isRuntimeEventRepoKnown = ({ repoId, executionHostId }: OwnedWorktreeEvent): boolean =>
    (useAppStore.getState().repos ?? []).some(
      (repo) => repo.id === repoId && getRepoExecutionHostId(repo) === executionHostId
    )
  const ensureRuntimeEventRepoKnown = async (
    environmentId: string,
    event: OwnedWorktreeEvent
  ): Promise<void> => {
    if (isRuntimeEventRepoKnown(event)) {
      return
    }
    await useAppStore.getState().fetchRuntimeEnvironmentRepos(environmentId)
  }

  const runtimeProjectRefreshScheduler = createRuntimeProjectCatalogRefreshScheduler()
  const requestProjectRefresh = (environmentId: string): void => {
    invalidateRemoteWorktreeLineage(useAppStore.getState, environmentId)
    runtimeProjectRefreshScheduler.request(environmentId)
  }

  const handleRuntimeClientEvent = (
    environmentId: string,
    event: RuntimeClientEvent,
    generation = getEnvironmentSshStateGeneration(environmentId)
  ): void => {
    if (event.type === 'notificationAttentionAcknowledged') {
      void window.api.notifications
        .acknowledgeAttention(event.acknowledgement, toRuntimeExecutionHostId(environmentId))
        .catch((error: unknown) =>
          console.warn('[notifications] Remote acknowledgement failed', error)
        )
      return
    }
    if (applyHostWorkspaceRowEvent(environmentId, event) || pipelineTrust(event, environmentId)) {
      return
    }
    if (event.type === 'terminalSideEffects') {
      const ptyId = clientPtyIdOf(event.batch, environmentId)
      if (ptyId) {
        enqueueTerminalSideEffectBatch({ ...event.batch, ptyId })
      }
      return
    }
    if (event.type === 'nativeChatLaunchDraftResolved') {
      applyNativeChatLaunchDraftResolved(useAppStore.getState(), event)
      return
    }
    // A paired desktop keeps its own Workspace options; it reads only the host's columns, for the host's cards.
    if (event.type === 'workspaceViewChanged') {
      void useAppStore.getState().fetchHostWorkspaceStatuses(environmentId)
      return
    }
    if (event.type === 'reposChanged') {
      requestProjectRefresh(environmentId)
      return
    }
    if (event.type === 'agentCliUpdateFinished') {
      useAppStore.getState().recheckAgentCliUpdates({ kind: 'environment', environmentId })
      return
    }
    if (emitRuntimeClientWindowEvent(environmentId, event)) {
      return
    }
    if (event.type === 'botsChanged') {
      emitPairedBotsChanged(environmentId, readBotChangeScopeWithItems(event))
      return
    }
    if (event.type === 'orchestrationSessionWorkersChanged') {
      noteOrchestrationSessionWorkersChanged(environmentId, event.sessionId)
      return
    }
    if (event.type === 'browserProfilesChanged') {
      const hostId = toRuntimeExecutionHostId(environmentId)
      noteBrowserProfileChange(useAppStore.getState(), hostId, event)
      void appStoreActions.fetchBrowserSessionProfiles(hostId, event)
      return
    }
    if (event.type === 'sshStateChanged') {
      applyRuntimeEnvironmentSshStateChanged(environmentId, event.targetId, event.state, generation)
      return
    }
    const endpoint = { kind: 'environment' as const, environmentId }
    if (event.type === 'worktreesChanged') {
      if (event.sortOrderOnly !== true) {
        invalidateRemoteWorktreeLineage(useAppStore.getState, environmentId)
      }
      const owned = adoptFromEndpoint(endpoint, {
        kind: 'worktreeEvent',
        row: {
          repoId: event.repoId,
          ...(event.sortOrderOnly === true ? { sortOrderOnly: true } : {})
        }
      })
      const sortOrders =
        event.sortOrderOnly === true ? readPublishedSortOrders(event.sortOrders) : null
      if (sortOrders && isRuntimeEventRepoKnown(owned)) {
        // Why sync: published values must enqueue in receipt order; an unknown repo refetches instead.
        worktreeChangeRefreshQueue.enqueue({ ...owned, sortOrders })
        return
      }
      void ensureRuntimeEventRepoKnown(environmentId, owned).then(() =>
        worktreeChangeRefreshQueue.enqueue(owned)
      )
      return
    }
    if (event.type === 'linearLinkedIssueUpdated') {
      refreshDefaultLinkedLinearIssue(event)
      linearRefresh.handle(endpoint, event)
      return
    }
    // This window builds its sidebar from its own store, never from a host's phone feed.
    if (event.type === 'sidebarInputsChanged') {
      return
    }
    if (event.type !== 'activateWorktree') {
      return
    }
    // Older hosts broadcast local/CLI activation without an address; that is not this viewer's intent.
    if (!event.navigation || !navigationTargetsClients(event.navigation)) {
      return
    }
    const runtimeGeneration = getRuntimeEnvironmentConnectionGeneration(environmentId)
    const runtimeRevision = getRuntimeEnvironmentRevision(environmentId)
    const isCurrent = (): boolean =>
      !stopped &&
      generation === getEnvironmentSshStateGeneration(environmentId) &&
      runtimeGeneration === getRuntimeEnvironmentConnectionGeneration(environmentId) &&
      runtimeRevision === getRuntimeEnvironmentRevision(environmentId)
    const owned = adoptFromEndpoint(endpoint, {
      kind: 'worktreeEvent',
      row: { repoId: event.repoId }
    })
    void ensureRuntimeEventRepoKnown(environmentId, owned)
      .then(() => {
        return isCurrent()
          ? activateNotifiedWorktree(event, {
              allowRuntimeEnvironment: true,
              executionHostId: owned.executionHostId,
              isCurrent
            })
          : undefined
      })
      .catch((error) => {
        console.error('Failed to activate runtime-created worktree:', error)
      })
  }

  setRuntimeEnvironmentCatalogSource({
    list: () => listRuntimeEnvironmentsForDisplay(useAppStore.getState),
    publish: (environments) => useAppStore.getState().setRuntimeEnvironments(environments)
  })
  unsubs.push(() => setRuntimeEnvironmentCatalogSource(null))
  // `orca environment add/rm` edits the registry without any renderer request (#25251).
  const stopCatalogChanged = window.api.runtimeEnvironments?.onCatalogChanged?.(() => {
    // A newly added host has no status, so it is never subscribed until probed (#55586).
    void refreshRuntimeEnvironmentCatalog().then(
      () => stopped || useAppStore.getState().probeUnprobedRuntimeEnvironments()
    )
  })
  if (stopCatalogChanged) {
    unsubs.push(stopCatalogChanged)
  }
  // Automation notices sent while a server was away are lost. One reconnect asks more than once.
  const automationsCatchUp = createRuntimeProjectRefreshScheduler({
    refresh: async (environmentId) => emitAutomationsChangedWindowEvent({ environmentId })
  })
  // Each host needs one initial Items refresh in this window. A replay covers it too.
  const syncedItemHosts = new Set<string>()
  const catchUpAfterGap = (id: string): void => {
    syncedItemHosts.add(id)
    catchUpHostAfterGap(id, requestProjectRefresh)
    automationsCatchUp.request(id)
  }
  const followRelayedStream = createRelayedStreamFollower(catchUpAfterGap)
  const runtimeClientEventsSync = createRuntimeClientEventsSync({
    getDesiredEnvironmentIds: () => getRuntimeClientEventEnvironmentIds(readSyncState()),
    getSubscriptionKey: (environmentId) => buildRuntimeClientEventEnvironmentKey([environmentId]),
    subscribe: (environmentId, onEvent, onError, isCurrent, onClose) => {
      const sshGeneration = getEnvironmentSshStateGeneration(environmentId)
      const runtimeGeneration = getRuntimeEnvironmentConnectionGeneration(environmentId)
      const runtimeRevision = getRuntimeEnvironmentRevision(environmentId)
      // The follower notes each stream's end, so a read waits for the next stream's admission.
      return followRelayedStream(environmentId, { onError, onClose }, (stream, onStreamError) =>
        subscribeRuntimeClientEvents(
          environmentId,
          (event) => {
            if (
              sshGeneration === getEnvironmentSshStateGeneration(environmentId) &&
              runtimeGeneration === getRuntimeEnvironmentConnectionGeneration(environmentId) &&
              runtimeRevision === getRuntimeEnvironmentRevision(environmentId)
            ) {
              onEvent(event)
            }
          },
          onStreamError,
          () => {
            if (!isCurrent()) {
              return
            }
            stream.onReplay()
            invalidateRuntimeClientEventReplay({
              getSshStateReference: () => useAppStore.getState().sshStateByEnvironment,
              refreshRuntimeStatus: () => refreshStreamHostStatus(environmentId),
              requestProjectRefresh: () => catchUpAfterGap(environmentId),
              markEnvironmentSshStateStale: () =>
                useAppStore.getState().markEnvironmentSshStateStale(environmentId),
              hydrateEnvironmentSshState: () =>
                hydrateRuntimeEnvironmentSshState(environmentId, { force: true }),
              sync: () => runtimeClientEventsSync.sync([environmentId])
            })
          },
          {
            hostsBrowserPages: hostsBrowserPagesFor(environmentId),
            onClose: stream.onClose,
            onReady: () => {
              stream.onReady()
              if (isCurrent()) {
                rereadOrchestrationSessionWorkersOnStreamReady(environmentId)
                const hostId = toRuntimeExecutionHostId(environmentId)
                if (isDefaultBrowserProfileUnverified(hostId)) {
                  void appStoreActions.fetchBrowserSessionProfiles(hostId)
                }
                // Direct hosts can answer Items before their stream starts delivering changes.
                // Relayed hosts already wait for admission to read.
                if (
                  !syncedItemHosts.has(environmentId) &&
                  parseRelayedWslHostEnvironmentId(environmentId) === null
                ) {
                  syncedItemHosts.add(environmentId)
                  emitPairedBotsChanged(environmentId, { kinds: ['items'] })
                }
              }
            }
          }
        )
      )
    },
    onEvent: handleRuntimeClientEvent,
    onDispose: followRelayedStream.dispose
  })

  // Seed connected-runtime discovery or existing remote projects stay hidden until Add Project.
  const initialRuntimeEnvironmentState = readSyncState()
  const runtimeClientEventEnvironmentIds = getRuntimeClientEventEnvironmentIds(
    initialRuntimeEnvironmentState
  )
  // A relayed host is read only once its stream is admitted; an earlier read may wake it.
  const refreshOnceAdmitted = (id: string): void =>
    followRelayedStream.afterAdmission(id, () => {
      requestProjectRefresh(id)
      automationsCatchUp.request(id)
    })
  runtimeClientEventEnvironmentIds.forEach(refreshOnceAdmitted)
  const reachableRuntimeEnvironmentIds = getReachableRuntimeEnvironmentIds(
    initialRuntimeEnvironmentState
  )
  const handleRuntimeEnvironmentStoreWrite = createRuntimeEnvironmentStoreSyncSubscriber({
    initialDesiredEnvironmentIds: runtimeClientEventEnvironmentIds,
    initialReachableEnvironmentIds: reachableRuntimeEnvironmentIds,
    buildEnvironmentKey: buildRuntimeClientEventEnvironmentKey,
    getDesiredEnvironmentIds: getRuntimeClientEventEnvironmentIds,
    getReachableEnvironmentIds: getReachableRuntimeEnvironmentIds,
    // The scheduler coalesces bursts per environment.
    requestProjectRefresh: refreshOnceAdmitted,
    markEnvironmentSshStateStale: (environmentId) => {
      // No-op when the environment has no SSH bucket (e.g. web client).
      useAppStore.getState().markEnvironmentSshStateStale(environmentId)
    },
    sync: runtimeClientEventsSync.sync
  })
  const unsubscribeRuntimeEnvironmentStore = subscribeAppStoreWithStatuses(
    runtimeEnvironmentSyncWrites(handleRuntimeEnvironmentStoreWrite)
  )
  unsubs.push(syncStreamsOnRelayedWslHostLists(readSyncState, handleRuntimeEnvironmentStoreWrite))
  // Subscribe before streams start; replay invalidation can synchronously publish SSH buckets needing exactly one replacement subscription.
  runtimeClientEventsSync.sync()
  unsubs.push(
    runtimeClientEventsSync.stop,
    runtimeProjectRefreshScheduler.stop,
    automationsCatchUp.stop
  )

  return unsubscribeRuntimeEnvironmentStore
}
