import { RuntimeAgentDetectionNeedsServerUpdateError } from './runtime-agent-detection-request'
export {
  callRuntimeAgentDetection,
  RuntimeAgentDetectionNeedsServerUpdateError
} from './runtime-agent-detection-request'
import type { getConnectionIdFromState } from '@/lib/workspace/ownership/connection-owner-resolution'
import {
  captureRuntimeAgentListOwner,
  requestRuntimeAgentList,
  requestRuntimeAgentRefresh
} from './runtime-agent-list-request'
import { isIncompleteAgentList } from './incomplete-agent-lists'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import {
  getRuntimeAgentInventoryEnvironmentId,
  getRuntimeAgentInventoryKey
} from './runtime-agent-inventory-key'

// Probe where the workspace runs; inventory keys distinguish host defaults from workspace-scoped results.
export type RuntimeDetectedAgentsSlice = {
  runtimeAgentInventoryOutcome: (key: string) => 'pending' | 'successful' | 'failed'
  runtimeDetectedAgentIds: Record<string, TuiAgent[] | null>
  isDetectingRuntimeAgents: Record<string, boolean>
  isRefreshingRuntimeAgents: Record<string, boolean>
  /** Keys whose host is too old to list that workspace's agents; their list is empty. */
  runtimeAgentDetectionNeedsServerUpdate: Record<string, boolean>
  ensureRuntimeDetectedAgents: (
    environmentId: string,
    worktreeId?: string | null
  ) => Promise<TuiAgent[]>
  /** Refresh login-shell PATH; fall back to detectAgents only for servers predating refreshAgents. */
  refreshRuntimeDetectedAgents: (
    environmentId: string,
    worktreeId?: string | null,
    options?: { userInitiated?: boolean }
  ) => Promise<TuiAgent[]>
  /** For a launch whose agent is missing from an incomplete list: waits for every folder. Null when it fails. */
  scanAllRuntimeAgentFolders: (
    environmentId: string,
    worktreeId?: string | null
  ) => Promise<TuiAgent[] | null>
  clearRuntimeDetectedAgents: (environmentId: string) => void
  /** Prune removed environments’ inventories via setRuntimeEnvironments. */
  retainRuntimeDetectedAgents: (environmentIds: Iterable<string>) => void
}

// Keep deduplicated promises outside serializable Zustand state.
const runtimeDetectPromises = new Map<string, Promise<TuiAgent[]>>()
const latestOutcome = new Map<string, 'pending' | 'successful' | 'failed'>()
const runtimeRefreshPromises = new Map<string, Promise<TuiAgent[]>>()
const runtimeCompleteScanPromises = new Map<string, Promise<TuiAgent[] | null>>()
const explicitRefreshes = new WeakSet<Promise<TuiAgent[]>>()

function withoutKeys<T>(record: Record<string, T>, drop: (key: string) => boolean) {
  let changed = false
  const next: Record<string, T> = {}
  for (const [key, value] of Object.entries(record)) {
    if (drop(key)) {
      changed = true
    } else {
      next[key] = value
    }
  }
  return changed ? next : record
}

export type RuntimeDetectedAgentsStoreState = RuntimeDetectedAgentsSlice &
  Parameters<typeof getConnectionIdFromState>[0]

export type RuntimeDetectedAgentsStoreSetState = (
  partial:
    | Partial<RuntimeDetectedAgentsStoreState>
    | ((state: RuntimeDetectedAgentsStoreState) => Partial<RuntimeDetectedAgentsStoreState>)
) => void

export const createRuntimeDetectedAgentsSlice: (
  set: RuntimeDetectedAgentsStoreSetState,
  get: () => RuntimeDetectedAgentsStoreState,
  store?: unknown
) => RuntimeDetectedAgentsSlice = (set, get) => {
  // Drops every workspace's inventory for the environments `drop` selects.
  const dropEnvironments = (drop: (environmentId: string) => boolean): void => {
    const dropKey = (key: string) => drop(getRuntimeAgentInventoryEnvironmentId(key))
    for (const promises of [
      runtimeDetectPromises,
      runtimeRefreshPromises,
      runtimeCompleteScanPromises
    ]) {
      for (const key of promises.keys()) {
        if (dropKey(key)) {
          promises.delete(key)
        }
      }
    }
    ;[...latestOutcome.keys()].filter(dropKey).forEach((key) => latestOutcome.delete(key))
    set((s) => {
      const runtimeDetectedAgentIds = withoutKeys(s.runtimeDetectedAgentIds, dropKey)
      const isDetectingRuntimeAgents = withoutKeys(s.isDetectingRuntimeAgents, dropKey)
      const isRefreshingRuntimeAgents = withoutKeys(s.isRefreshingRuntimeAgents, dropKey)
      const runtimeAgentDetectionNeedsServerUpdate = withoutKeys(
        s.runtimeAgentDetectionNeedsServerUpdate,
        dropKey
      )
      return runtimeDetectedAgentIds === s.runtimeDetectedAgentIds &&
        isDetectingRuntimeAgents === s.isDetectingRuntimeAgents &&
        isRefreshingRuntimeAgents === s.isRefreshingRuntimeAgents &&
        runtimeAgentDetectionNeedsServerUpdate === s.runtimeAgentDetectionNeedsServerUpdate
        ? s
        : {
            runtimeDetectedAgentIds,
            isDetectingRuntimeAgents,
            isRefreshingRuntimeAgents,
            runtimeAgentDetectionNeedsServerUpdate
          }
    })
  }

  // Commits a settled detection; an old host commits an empty list, never its default.
  const commitDetection = (key: string, agents: TuiAgent[], needsServerUpdate: boolean): void => {
    // An empty incomplete list would claim that the host has no agents.
    const unanswered = agents.length === 0 && isIncompleteAgentList(agents)
    latestOutcome.set(key, unanswered ? 'failed' : 'successful')
    set((s) => ({
      ...(unanswered
        ? {}
        : { runtimeDetectedAgentIds: { ...s.runtimeDetectedAgentIds, [key]: agents } }),
      isDetectingRuntimeAgents: { ...s.isDetectingRuntimeAgents, [key]: false },
      isRefreshingRuntimeAgents: { ...s.isRefreshingRuntimeAgents, [key]: false },
      runtimeAgentDetectionNeedsServerUpdate: needsServerUpdate
        ? { ...s.runtimeAgentDetectionNeedsServerUpdate, [key]: true }
        : withoutKeys(s.runtimeAgentDetectionNeedsServerUpdate, (k) => k === key)
    }))
  }

  return {
    runtimeAgentInventoryOutcome: (key) => latestOutcome.get(key) ?? 'pending',
    runtimeDetectedAgentIds: {},
    isDetectingRuntimeAgents: {},
    isRefreshingRuntimeAgents: {},
    runtimeAgentDetectionNeedsServerUpdate: {},

    ensureRuntimeDetectedAgents: (environmentId: string, worktreeId?: string | null) => {
      const key = getRuntimeAgentInventoryKey(environmentId, worktreeId)
      const inflightRefresh = runtimeRefreshPromises.get(key)
      if (inflightRefresh) {
        return inflightRefresh
      }
      const existing = get().runtimeDetectedAgentIds[key]
      // Retry empty results so installs/PATH fixes appear without reconnect; nonempty results remain cached.
      if (existing?.length) {
        return Promise.resolve(existing)
      }
      const inflight = runtimeDetectPromises.get(key)
      if (inflight) {
        return inflight
      }

      latestOutcome.set(key, 'pending')
      set((s) => ({
        isDetectingRuntimeAgents: { ...s.isDetectingRuntimeAgents, [key]: true }
      }))

      const pending = requestRuntimeAgentList(
        captureRuntimeAgentListOwner(get, environmentId, worktreeId),
        true
      )
        .then((typed) => {
          // Removed or re-paired environments must not regain stale entries from in-flight detection.
          if (runtimeDetectPromises.get(key) === pending) {
            commitDetection(key, typed, false)
          }
          return typed
        })
        .catch((error: unknown): TuiAgent[] => {
          // Disconnected/incompatible probes stay retryable; ignore results detached by removal or re-pair.
          if (runtimeDetectPromises.get(key) !== pending) {
            return []
          }
          if (error instanceof RuntimeAgentDetectionNeedsServerUpdateError) {
            commitDetection(key, [], true)
          } else {
            latestOutcome.set(key, 'failed')
            set((s) => ({
              isDetectingRuntimeAgents: { ...s.isDetectingRuntimeAgents, [key]: false }
            }))
          }
          return []
        })
        .finally(() => {
          if (runtimeDetectPromises.get(key) === pending) {
            runtimeDetectPromises.delete(key)
          }
        })

      runtimeDetectPromises.set(key, pending)
      return pending
    },

    refreshRuntimeDetectedAgents: (
      environmentId: string,
      worktreeId?: string | null,
      options = {}
    ) => {
      const key = getRuntimeAgentInventoryKey(environmentId, worktreeId)
      const inflight = runtimeRefreshPromises.get(key)
      if (inflight && (!options.userInitiated || explicitRefreshes.has(inflight))) {
        return inflight
      }

      // New PATH refresh supersedes older detects; their late results must not overwrite it.
      runtimeDetectPromises.delete(key)
      latestOutcome.set(key, 'pending')
      set((s) => ({
        isRefreshingRuntimeAgents: { ...s.isRefreshingRuntimeAgents, [key]: true }
      }))

      const owner = captureRuntimeAgentListOwner(get, environmentId, worktreeId)
      const request = () => requestRuntimeAgentRefresh(owner, options.userInitiated)
      const pending = (
        inflight
          ? inflight.then(() =>
              runtimeRefreshPromises.get(key) === pending
                ? request()
                : (get().runtimeDetectedAgentIds[key] ?? [])
            )
          : request()
      )
        .then((typed) => {
          // Ignore refreshes detached by environment removal or re-pair.
          if (runtimeRefreshPromises.get(key) === pending) {
            commitDetection(key, typed, false)
          }
          return typed
        })
        .catch((error: unknown) => {
          if (
            error instanceof RuntimeAgentDetectionNeedsServerUpdateError &&
            runtimeRefreshPromises.get(key) === pending
          ) {
            commitDetection(key, [], true)
            return []
          }
          // Disconnects keep Refresh retryable and preserve the last agent list.
          if (runtimeRefreshPromises.get(key) === pending) {
            latestOutcome.set(key, 'failed')
            set((s) => ({
              isDetectingRuntimeAgents: { ...s.isDetectingRuntimeAgents, [key]: false },
              isRefreshingRuntimeAgents: { ...s.isRefreshingRuntimeAgents, [key]: false }
            }))
          }
          return get().runtimeDetectedAgentIds[key] ?? []
        })
        .finally(() => {
          if (runtimeRefreshPromises.get(key) === pending) {
            runtimeRefreshPromises.delete(key)
          }
        })

      if (options.userInitiated) {
        explicitRefreshes.add(pending)
      }
      runtimeRefreshPromises.set(key, pending)
      return pending
    },

    scanAllRuntimeAgentFolders: (environmentId: string, worktreeId?: string | null) => {
      const key = getRuntimeAgentInventoryKey(environmentId, worktreeId)
      const running = runtimeCompleteScanPromises.get(key)
      if (running) {
        return running
      }
      const isCurrent = (): boolean => runtimeCompleteScanPromises.get(key) === pending
      const pending: Promise<TuiAgent[] | null> = requestRuntimeAgentList(
        captureRuntimeAgentListOwner(get, environmentId, worktreeId),
        false
      )
        .then((agents) => {
          const listed = get().runtimeDetectedAgentIds[key]
          if (isCurrent() && (!listed || isIncompleteAgentList(listed))) {
            latestOutcome.set(key, 'successful')
            set((s) => ({
              runtimeDetectedAgentIds: { ...s.runtimeDetectedAgentIds, [key]: agents }
            }))
          }
          return agents
        })
        .catch(() => null)
        .finally(() => {
          if (isCurrent()) {
            runtimeCompleteScanPromises.delete(key)
          }
        })
      runtimeCompleteScanPromises.set(key, pending)
      return pending
    },

    clearRuntimeDetectedAgents: (environmentId: string) => {
      dropEnvironments((id) => id === environmentId)
    },

    retainRuntimeDetectedAgents: (environmentIds: Iterable<string>) => {
      const keep = new Set(environmentIds)
      dropEnvironments((id) => !keep.has(id))
    }
  }
}
