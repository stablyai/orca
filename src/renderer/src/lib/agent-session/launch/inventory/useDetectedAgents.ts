import { useAppStateViewActive, useAppStateValue } from '@/store/retained-views/app-state-view'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useAppStore } from '@/store/index'
import { useRuntimeHostStatusViewSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { getLocalAgentPreflightContext } from '@/runtime/hosts/preflight/local-preflight-context'
import { localAgentInventoryContextKey } from '@/runtime/hosts/preflight/local-preflight-context-key'
import { runtimeHostContactForEntry } from '../../../../../../shared/remote-runtime/host-status/runtime-host-contact'
import { getRuntimeAgentInventoryKey } from '@/store/slices/agent-inventory/runtime-agent-inventory-key'
import type { TuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent'
import { observedAgentTargetsForGroup } from './observed-agent-targets'
import { useRelayedWslHostReach } from './use-relayed-wsl-host-unavailable'

export type AgentObservationGroup = { worktreeId: string; groupId: string }

export type UseDetectedAgentsResult = {
  /** Null while detection is in flight on first load. */
  detectedIds: TuiAgent[] | null
  isLoading: boolean
  /** True when the first probe for this mounted remote target finished without a result. */
  detectionFailed: boolean
  isRefreshing: boolean
  /** True when the runtime host is too old to list this workspace's agents. */
  needsServerUpdate: boolean
  /** Why a relayed WSL host can't be reached now (stopped, offline machine), as its machine says. */
  hostUnavailableReason?: string | null
  /** A relayed WSL host whose machine is still being reached: not a failure yet. */
  hostChecking?: boolean
  /** Refresh the list’s owner host and publish to all surfaces; concurrent refreshes share the pending promise. */
  refresh: () => Promise<TuiAgent[]>
}

export type AgentDetectionTarget =
  | { kind: 'local'; worktreeId?: string | null; contextKey?: string }
  | { kind: 'ssh'; connectionId: string }
  // worktreeId: the host resolves that workspace's runtime; absent means the host default.
  | { kind: 'runtime'; environmentId: string; worktreeId?: string | null }

function normalizeAgentDetectionTarget(
  target: AgentDetectionTarget | string | null | undefined
): AgentDetectionTarget | undefined {
  if (target === undefined) {
    return undefined
  }
  if (target === null) {
    return { kind: 'local' }
  }
  if (typeof target === 'string') {
    return { kind: 'ssh', connectionId: target }
  }
  return target
}

/** Local Settings requests a complete inventory; launch surfaces use enabled agents. Remote inventories remain complete. */
export function useDetectedAgents(
  connectionId: AgentDetectionTarget | string | null | undefined,
  inventory: 'enabled' | 'all' = 'enabled',
  /** A tab group's launch surface keeps what it observed across a released layout's remount. */
  observationGroup?: AgentObservationGroup
): UseDetectedAgentsResult {
  const viewActive = useAppStateViewActive()
  const target = normalizeAgentDetectionTarget(connectionId)
  const observationWorktreeId = observationGroup?.worktreeId
  const observationGroupId = observationGroup?.groupId
  // Keyed on the group so a strip moved to another group reads that group's hosts; resolved once, not per render.
  const observedRemoteTargetKeys = useMemo(
    () =>
      observationWorktreeId && observationGroupId
        ? observedAgentTargetsForGroup(observationWorktreeId, observationGroupId)
        : new Set<string>(),
    [observationWorktreeId, observationGroupId]
  )
  // Undefined ownership stays loading so remote hydration cannot flash local agents.
  const isUnknown = target === undefined
  const targetKind = target?.kind
  const targetId =
    target?.kind === 'ssh'
      ? target.connectionId
      : target?.kind === 'runtime'
        ? target.environmentId
        : null
  const localWorktreeId = target?.kind === 'local' ? target.worktreeId : undefined
  const runtimeWorktreeId = target?.kind === 'runtime' ? target.worktreeId : undefined
  // Records for a runtime host are per workspace; ssh/local records keep their own keys.
  const recordKey =
    targetKind === 'runtime' && targetId
      ? getRuntimeAgentInventoryKey(targetId, runtimeWorktreeId)
      : targetId
  const includeDisabled = inventory === 'all'
  const completeLocalContextKey = useAppStateValue((s) =>
    targetKind === 'local' && includeDisabled
      ? localAgentInventoryContextKey(
          getLocalAgentPreflightContext(s, undefined, undefined, localWorktreeId),
          true
        )
      : undefined
  )
  const localContextKey =
    completeLocalContextKey ?? (target?.kind === 'local' ? target.contextKey : undefined)
  const remoteTargetKey =
    targetKind === 'ssh' && targetId
      ? `ssh:${targetId}`
      : targetKind === 'runtime' && recordKey
        ? `runtime:${recordKey}`
        : null
  // Why: a re-pair clears the record; re-running the effect re-probes for a surface still waiting.
  const pairingRevision = useAppStateValue((s) => {
    if (targetKind !== 'runtime' || !targetId) {
      return undefined
    }
    const environment = s.runtimeEnvironments.find((entry) => entry.id === targetId)
    return environment ? (environment.pairingRevision ?? environment.createdAt) : undefined
  })

  // Why: a probe that failed while the host was down must re-run once contact returns, and only then.
  // 'down' only when the host's status says so; a never-asked host is still probed as before.
  const runtimeContactEpoch = useRuntimeHostStatusViewSelector(targetId, (entry) => {
    if (targetKind !== 'runtime' || !targetId || !entry) {
      return null
    }
    return runtimeHostContactForEntry(entry).verdict === 'live'
      ? `${entry.connectionGeneration ?? 0}:${entry.hostContactEpoch ?? 0}`
      : 'down'
  })

  // A relayed WSL host's own reason (or a check still running) replaces a failed list's generic one.
  const relayedReach = useRelayedWslHostReach(targetKind === 'runtime' ? targetId : null)

  // The SSH counterpart: its disconnect clears the list, so only the return to connected re-lists it.
  // Null when the connection has no state yet: probe as before.
  const sshConnected = useAppStateValue((s) => {
    const status =
      targetKind === 'ssh' && targetId ? s.sshConnectionStates.get(targetId)?.status : undefined
    return status === undefined ? null : status === 'connected'
  })

  const detectedIds = useAppStateValue((s) => {
    if (isUnknown) {
      return null
    }
    if (targetKind === 'ssh' && targetId) {
      return s.remoteDetectedAgentIds[targetId] ?? null
    }
    if (targetKind === 'runtime' && recordKey) {
      return s.runtimeDetectedAgentIds[recordKey] ?? null
    }
    return localContextKey
      ? (s.localDetectedAgentIdsByContext[localContextKey] ?? null)
      : s.detectedAgentIds
  })
  // The complete local inventory caches for the session; remember whether this mount
  // already had one so a stale list gets one background refresh instead of a re-probe.
  const [hadCachedCompleteLocalInventory] = useState(() => includeDisabled && detectedIds !== null)
  const refreshedCachedCompleteLocalInventory = useRef(false)
  const isLoading = useAppStateValue((s) => {
    if (isUnknown) {
      return true
    }
    if (targetKind === 'ssh' && targetId) {
      return s.isDetectingRemoteAgents[targetId] ?? false
    }
    if (targetKind === 'runtime' && recordKey) {
      return s.isDetectingRuntimeAgents[recordKey] ?? false
    }
    return localContextKey
      ? (s.isDetectingLocalAgentsByContext[localContextKey] ?? false)
      : s.isDetectingAgents
  })
  const isRefreshing = useAppStateValue((s) => {
    if (targetKind === 'runtime' && recordKey) {
      return s.isRefreshingRuntimeAgents[recordKey] ?? false
    }
    if (targetKind === 'ssh' && targetId) {
      return s.isDetectingRemoteAgents[targetId] ?? false
    }
    if (targetKind !== 'local') {
      return false
    }
    return localContextKey
      ? (s.isRefreshingLocalAgentsByContext[localContextKey] ?? false)
      : s.isRefreshingAgents
  })
  const needsServerUpdate = useAppStateValue((s) =>
    targetKind === 'runtime' && recordKey
      ? s.runtimeAgentDetectionNeedsServerUpdate[recordKey] === true
      : false
  )
  const detectionFailed =
    detectedIds === null &&
    !isLoading &&
    !isRefreshing &&
    remoteTargetKey !== null &&
    observedRemoteTargetKeys.has(remoteTargetKey)
  const localProbePending = targetKind === 'local' && (isLoading || isRefreshing)
  // Refresh the inventory’s host; refreshing local PATH while showing remote agents would silently do nothing.
  const refresh = useCallback((): Promise<TuiAgent[]> => {
    if (isUnknown) {
      return Promise.resolve([])
    }
    // Imperative action reads avoid six inert subscriptions per retained tab bar.
    const state = useAppStore.getState()
    if (targetKind === 'runtime' && targetId) {
      return state.refreshRuntimeDetectedAgents(targetId, runtimeWorktreeId, {
        userInitiated: true
      })
    }
    if (targetKind === 'ssh' && targetId) {
      return state.refreshRemoteDetectedAgents(targetId)
    }
    // Only the refresh control calls this: a user act that may start a stopped WSL distro.
    return includeDisabled
      ? state.refreshAllDetectedAgents(localWorktreeId, {
          wakeWslDistro: true,
          userInitiated: true
        })
      : state.refreshDetectedAgents(localWorktreeId, { wakeWslDistro: true, userInitiated: true })
  }, [includeDisabled, isUnknown, localWorktreeId, runtimeWorktreeId, targetKind, targetId])

  useEffect(() => {
    if (!viewActive || isUnknown) {
      return
    }
    const isNewRemoteTarget =
      remoteTargetKey !== null && !observedRemoteTargetKeys.has(remoteTargetKey)
    // Remember every target seen by this mount so A → B → A does not repeatedly spawn probes for empty hosts.
    if (remoteTargetKey !== null) {
      observedRemoteTargetKeys.add(remoteTargetKey)
    }
    const state = useAppStore.getState()
    if (targetKind === 'ssh' && targetId) {
      const failedWhileOffline =
        sshConnected === false && state.remoteAgentInventoryOutcome(targetId) === 'failed'
      if (detectedIds === null) {
        if (!failedWhileOffline) {
          void state.ensureRemoteDetectedAgents(targetId)
        }
      } else if (isNewRemoteTarget && detectedIds.length > 0) {
        // Refresh once when a new launch surface observes a host; cached inventory may predate installs.
        void state.refreshRemoteDetectedAgents(targetId)
      } else if (isNewRemoteTarget) {
        // Empty results are intentionally retryable through the normal probe.
        void state.ensureRemoteDetectedAgents(targetId)
      }
    } else if (targetKind === 'runtime' && targetId) {
      const failedWhileOffline =
        runtimeContactEpoch === 'down' &&
        recordKey !== null &&
        state.runtimeAgentInventoryOutcome(recordKey) === 'failed'
      if (detectedIds === null) {
        if (!failedWhileOffline) {
          void state.ensureRuntimeDetectedAgents(targetId, runtimeWorktreeId)
        }
      } else if (isNewRemoteTarget && detectedIds.length > 0) {
        // Refresh once when a new launch surface observes a host; cached inventory may predate installs.
        void state.refreshRuntimeDetectedAgents(targetId, runtimeWorktreeId)
      } else if (isNewRemoteTarget) {
        // Empty results are intentionally retryable through the normal probe.
        void state.ensureRuntimeDetectedAgents(targetId, runtimeWorktreeId)
      }
    } else {
      if (detectedIds === null && !localProbePending) {
        void (includeDisabled
          ? state.ensureAllDetectedAgents(localWorktreeId)
          : state.ensureDetectedAgents(localWorktreeId))
      } else if (
        hadCachedCompleteLocalInventory &&
        detectedIds !== null &&
        !refreshedCachedCompleteLocalInventory.current
      ) {
        // Why: a CLI installed while the app ran must appear without a restart; no wake so a stopped WSL distro stays stopped.
        refreshedCachedCompleteLocalInventory.current = true
        void state.refreshAllDetectedAgents(localWorktreeId)
      }
    }
  }, [
    viewActive,
    includeDisabled,
    isUnknown,
    targetKind,
    targetId,
    remoteTargetKey,
    observedRemoteTargetKeys,
    recordKey,
    pairingRevision,
    runtimeContactEpoch,
    sshConnected,
    detectedIds,
    localProbePending,
    localWorktreeId,
    runtimeWorktreeId,
    localContextKey,
    hadCachedCompleteLocalInventory
  ])

  return {
    detectedIds,
    isLoading,
    detectionFailed,
    isRefreshing,
    needsServerUpdate,
    hostUnavailableReason: relayedReach.kind === 'unavailable' ? relayedReach.reason : null,
    hostChecking: relayedReach.kind === 'checking',
    refresh
  }
}
