import type { LocalAgentInventoryScope } from '@/runtime/hosts/preflight/local-preflight-context'
import type { AppState } from '../../types'
import type {
  PathSource,
  ShellHydrationFailureReason
} from '../../../../../shared/shell/launch/shell-path-hydration-types'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'

/** `wakeWslDistro`: a user act (a click, a runtime choice) that may start a stopped WSL distro. */
export type LocalAgentRefreshOptions = { wakeWslDistro?: boolean; userInitiated?: boolean }

export type LocalDetectedAgentState = {
  readLocalAgentInventory: (scope?: LocalAgentInventoryScope) => {
    ids: TuiAgent[] | null
    state: 'pending' | 'successful' | 'failed'
  }
  detectedAgentIds: TuiAgent[] | null
  isDetectingAgents: boolean
  isRefreshingAgents: boolean
  localDetectedAgentIdsByContext: Record<string, TuiAgent[] | null>
  isDetectingLocalAgentsByContext: Record<string, boolean>
  isRefreshingLocalAgentsByContext: Record<string, boolean>
  pathSource: PathSource | null
  pathFailureReason: ShellHydrationFailureReason | null
  ensureAllDetectedAgents: (scope?: LocalAgentInventoryScope) => Promise<TuiAgent[]>
  refreshAllDetectedAgents: (
    scope?: LocalAgentInventoryScope,
    options?: LocalAgentRefreshOptions
  ) => Promise<TuiAgent[]>
  ensureNativeDetectedAgents: () => Promise<TuiAgent[]>
  /** Re-reads this computer's own agents; under WSL the workspace refresh does not reach them. */
  refreshNativeDetectedAgents: () => Promise<TuiAgent[]>
  ensureDetectedAgents: (scope?: LocalAgentInventoryScope) => Promise<TuiAgent[]>
  /** Why the focused (or given) workspace's last agent probe was refused by the WSL gate, if it was. */
  readLocalAgentInventoryRefusal: (
    scope?: LocalAgentInventoryScope
  ) => 'stopped' | 'unverifiable' | null
  refreshDetectedAgents: (
    scope?: LocalAgentInventoryScope,
    options?: LocalAgentRefreshOptions
  ) => Promise<TuiAgent[]>
  clearLocalDetectedAgentContextsForProjects: (projectIds: readonly string[]) => void
  clearLocalDetectedAgents: () => void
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
