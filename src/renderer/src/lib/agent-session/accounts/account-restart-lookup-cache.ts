import {
  createLocalRuntimeProjectLookup,
  getLocalProjectExecutionRuntimeContext,
  type LocalRuntimeProjectLookup
} from '@/runtime/hosts/preflight/local-preflight-context'
import type { AppState } from '@/store/types'
import type { ProjectExecutionRuntimeResolution } from '../../../../../shared/execution-host/project-execution-runtime'

export type AccountRestartStartupLookupCache = {
  projectLookup: LocalRuntimeProjectLookup
  projectRuntimeByWorktreeId: Map<string, ProjectExecutionRuntimeResolution | undefined>
}

export function createAccountRestartStartupLookupCache(
  state: Pick<AppState, 'projects'>
): AccountRestartStartupLookupCache {
  return {
    projectLookup: createLocalRuntimeProjectLookup(state.projects),
    projectRuntimeByWorktreeId: new Map()
  }
}

export function readCachedLocalProjectRuntime(
  state: AppState,
  worktreeId: string,
  lookupCache?: AccountRestartStartupLookupCache
): ProjectExecutionRuntimeResolution | undefined {
  if (!lookupCache) {
    return getLocalProjectExecutionRuntimeContext(state, worktreeId)
  }
  if (lookupCache.projectRuntimeByWorktreeId.has(worktreeId)) {
    return lookupCache.projectRuntimeByWorktreeId.get(worktreeId)
  }
  const resolved = getLocalProjectExecutionRuntimeContext(
    state,
    worktreeId,
    undefined,
    undefined,
    undefined,
    lookupCache.projectLookup
  )
  lookupCache.projectRuntimeByWorktreeId.set(worktreeId, resolved)
  return resolved
}
