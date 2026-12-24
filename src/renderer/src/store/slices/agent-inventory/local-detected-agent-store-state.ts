import type { AppState } from '../../types'
import type { LocalAgentInventoryOutcome } from './local-agent-inventory-outcome'
import type {
  PathSource,
  ShellHydrationFailureReason
} from '../../../../../shared/shell/launch/shell-path-hydration-types'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'

/** `wakeWslDistro`: a user act (a click, a runtime choice) that may start a stopped WSL distro. */
export type LocalAgentRefreshOptions = { wakeWslDistro?: boolean; userInitiated?: boolean }

export type LocalAgentInventoryLifecycle = {
  detectPromises: Map<string, Promise<TuiAgent[]>>
  refreshPromises: Map<string, Promise<TuiAgent[]>>
  /** Silent background revalidations keyed by physical host/distro scope, separate from joinable refreshes. */
  staleRefreshPromises: Map<string, Promise<void>>
  /** Scans a launch waits for past a silent folder. No picker joins them: they may never end. */
  completeScanPromises: Map<string, Promise<TuiAgent[] | null>>
  /** Timestamp (ms) when each inventory contextKey was last settled by detect or refresh. */
  lastFreshAtByContext: Map<string, number>
  /** Monotonic probe sequence last started for each contextKey, guarding against out-of-order stale settlements. */
  contextProbeSeq: Map<string, number>
  /** Maps each cached inventory contextKey to its physical host/distro scope for WSL propagation & eviction. */
  hostScopeByContextKey: Map<string, string>
  /** Refreshes sent as a user act; a background one may be refused for a stopped WSL distro. */
  wakeRefreshes: WeakSet<Promise<TuiAgent[]>>
  explicitRefreshes: WeakSet<Promise<TuiAgent[]>>
  /** Contexts whose last probe the E9 gate refused (distro not running), not a real failure. */
  refusedContextKeys: Set<string>
  /** Of those, the ones WSL said are stopped, rather than not answering whether they run. */
  stoppedContextKeys: Set<string>
  keptThroughFailure: WeakSet<TuiAgent[]>
  failedDetectContextKeys: Set<string>
  detectedContextKey: string | null
  legacyDetectContextKey: string | null
  legacyRefreshContextKey: string | null
  localDetectionGeneration: number
  probeSequence: number
}

export type LocalDetectedAgentState = {
  readLocalAgentInventory: (worktreeId?: string | null) => LocalAgentInventoryOutcome
  detectedAgentIds: TuiAgent[] | null
  isDetectingAgents: boolean
  isRefreshingAgents: boolean
  localDetectedAgentIdsByContext: Record<string, TuiAgent[] | null>
  isDetectingLocalAgentsByContext: Record<string, boolean>
  isRefreshingLocalAgentsByContext: Record<string, boolean>
  pathSource: PathSource | null
  pathFailureReason: ShellHydrationFailureReason | null
  ensureAllDetectedAgents: (worktreeId?: string | null, nativeHost?: boolean) => Promise<TuiAgent[]>
  refreshAllDetectedAgents: (
    worktreeId?: string | null,
    options?: LocalAgentRefreshOptions
  ) => Promise<TuiAgent[]>
  ensureNativeDetectedAgents: () => Promise<TuiAgent[]>
  /** Re-reads this computer's own agents; under WSL the workspace refresh does not reach them. */
  refreshNativeDetectedAgents: () => Promise<TuiAgent[]>
  ensureDetectedAgents: (worktreeId?: string | null) => Promise<TuiAgent[]>
  /** For a launch whose agent is missing from an incomplete list: waits for every folder. Null when it fails. */
  scanAllLocalAgentFolders: (worktreeId?: string | null) => Promise<TuiAgent[] | null>
  /** Why the focused (or given) workspace's last agent probe was refused by the WSL gate, if it was. */
  readLocalAgentInventoryRefusal: (worktreeId?: string | null) => 'stopped' | 'unverifiable' | null
  refreshDetectedAgents: (
    worktreeId?: string | null,
    options?: LocalAgentRefreshOptions
  ) => Promise<TuiAgent[]>
  /** Background-refreshes a cached local inventory once it ages past the freshness window, never waking WSL. */
  refreshDetectedAgentsIfStale: (
    worktreeId?: string | null,
    includeDisabled?: boolean
  ) => Promise<void>
  clearLocalDetectedAgentContextsForProjects: (projectIds: readonly string[]) => void
  clearLocalDetectedAgents: () => void
}

export function createLocalAgentLifecycle(): LocalAgentInventoryLifecycle {
  return {
    detectPromises: new Map(),
    refreshPromises: new Map(),
    staleRefreshPromises: new Map(),
    completeScanPromises: new Map(),
    lastFreshAtByContext: new Map(),
    contextProbeSeq: new Map(),
    hostScopeByContextKey: new Map(),
    wakeRefreshes: new WeakSet(),
    explicitRefreshes: new WeakSet(),
    refusedContextKeys: new Set(),
    stoppedContextKeys: new Set(),
    keptThroughFailure: new WeakSet(),
    failedDetectContextKeys: new Set(),
    detectedContextKey: null,
    legacyDetectContextKey: null,
    legacyRefreshContextKey: null,
    localDetectionGeneration: 0,
    probeSequence: 0
  }
}

export function createEmptyLocalDetectedAgentState(): Pick<
  AppState,
  | 'detectedAgentIds'
  | 'isDetectingAgents'
  | 'isRefreshingAgents'
  | 'localDetectedAgentIdsByContext'
  | 'isDetectingLocalAgentsByContext'
  | 'isRefreshingLocalAgentsByContext'
  | 'pathSource'
  | 'pathFailureReason'
> {
  return {
    detectedAgentIds: null,
    isDetectingAgents: false,
    isRefreshingAgents: false,
    localDetectedAgentIdsByContext: {},
    isDetectingLocalAgentsByContext: {},
    isRefreshingLocalAgentsByContext: {},
    pathSource: null,
    pathFailureReason: null
  }
}

export function readNativeDetectedAgents(state: {
  localDetectedAgentIdsByContext?: LocalDetectedAgentState['localDetectedAgentIdsByContext']
}): TuiAgent[] | null {
  return state.localDetectedAgentIdsByContext?.host ?? null
}
