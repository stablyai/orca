import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import type { AppState } from '@/store/types'
import {
  getCachedWindowsTerminalCapabilities,
  hasCachedWindowsTerminalCapabilities
} from '../capabilities/windows-terminal-capabilities'
import type { ProjectExecutionRuntimeResolution } from '../../../../../shared/execution-host/project-execution-runtime'

export type LocalPreflightContext =
  | {
      wslDistro?: string | null
      wslDefault?: boolean
      runtimeContextKey?: string
      projectRuntime?: ProjectExecutionRuntimeResolution
    }
  | undefined

// Bound reference-stable selector snapshots as project/runtime IDs churn over a long renderer session.
const WSL_PREFLIGHT_CONTEXT_CACHE_MAX = 128
const PROJECT_RUNTIME_PREFLIGHT_CONTEXT_CACHE_MAX = 2048

// Insertion-order eviction keeps broad-selector cache hits read-only rather than mutating Map on every store write.
const wslPreflightContextsByDistro = new Map<string, NonNullable<LocalPreflightContext>>()
const projectRuntimePreflightContextsByKey = new Map<string, NonNullable<LocalPreflightContext>>()

export function getWslPreflightContext(wslDistro: string): NonNullable<LocalPreflightContext> {
  const cached = wslPreflightContextsByDistro.get(wslDistro)
  if (cached) {
    return cached
  }

  // Cache snapshot identities or Settings’ WSL selectors can loop through useSyncExternalStore.
  const context = Object.freeze({ wslDistro })
  storeCacheEntry(wslPreflightContextsByDistro, wslDistro, context, WSL_PREFLIGHT_CONTEXT_CACHE_MAX)
  return context
}

export function getProjectRuntimePreflightContext(
  resolution: ProjectExecutionRuntimeResolution
): NonNullable<LocalPreflightContext> {
  const cacheKey = getProjectRuntimeContextObjectCacheKey(resolution)
  const cached = projectRuntimePreflightContextsByKey.get(cacheKey)
  if (cached) {
    return cached
  }

  const wslDistro =
    resolution.status === 'resolved' && resolution.runtime.kind === 'wsl'
      ? resolution.runtime.distro
      : undefined
  // Cache runtime contexts too so adding projectRuntime cannot reintroduce selector identity churn.
  const context = Object.freeze({
    ...(wslDistro ? { wslDistro } : {}),
    projectRuntime: resolution
  })
  storeCacheEntry(
    projectRuntimePreflightContextsByKey,
    cacheKey,
    context,
    PROJECT_RUNTIME_PREFLIGHT_CONTEXT_CACHE_MAX
  )
  return context
}

function getProjectRuntimeContextObjectCacheKey(
  resolution: ProjectExecutionRuntimeResolution
): string {
  if (resolution.status === 'resolved') {
    return `${resolution.runtime.cacheKey}:${resolution.runtime.reason}`
  }
  return `${resolution.repair.cacheKey}:${resolution.repair.source}`
}

function storeCacheEntry<T>(
  cache: Map<string, T>,
  key: string,
  value: T,
  maxEntries: number
): void {
  cache.set(key, value)
  if (cache.size > maxEntries) {
    const oldest = cache.keys().next()
    if (!oldest.done) {
      cache.delete(oldest.value)
    }
  }
}

export type LocalProjectRuntimeWslContext = {
  wslAvailable?: boolean
  availableWslDistros?: readonly string[] | null
}

export function getCachedLocalProjectRuntimeWslContext(): LocalProjectRuntimeWslContext {
  // Why: preflight selectors are synchronous. Reuse an existing capability
  // answer when available without spawning WSL probes from store reads.
  if (!hasCachedWindowsTerminalCapabilities()) {
    return {}
  }
  const capabilities = getCachedWindowsTerminalCapabilities()
  return {
    wslAvailable: capabilities.wslAvailable,
    availableWslDistros: capabilities.wslDistros
  }
}

export type LocalProjectRuntimeState = Pick<
  AppState,
  'activeRepoId' | 'activeWorktreeId' | 'projects' | 'repos' | 'settings' | 'worktreesByRepo'
> &
  Partial<Pick<AppState, 'folderWorkspaces' | 'projectGroups' | 'activeWorkspaceExecutionHostId'>>

type LocalPreflightReader = (
  state: LocalProjectRuntimeState,
  appPlatform: NodeJS.Platform,
  wslContext: LocalProjectRuntimeWslContext
) => LocalPreflightContext

type CachedPreflight = LocalProjectRuntimeWslContext & {
  state: WeakRef<LocalProjectRuntimeState>
  appPlatform: NodeJS.Platform
  context: LocalPreflightContext
}

export function cacheLocalPreflight(read: LocalPreflightReader): LocalPreflightReader {
  let last: CachedPreflight | undefined
  return (state, appPlatform, wslContext) => {
    // Folder resolution can scan every repo. A weak reference lets old snapshots go.
    const previous = last?.state.deref()
    if (
      last &&
      previous &&
      last.appPlatform === appPlatform &&
      last.wslAvailable === wslContext.wslAvailable &&
      last.availableWslDistros === wslContext.availableWslDistros &&
      previous.activeRepoId === state.activeRepoId &&
      previous.activeWorktreeId === state.activeWorktreeId &&
      previous.activeWorkspaceExecutionHostId === state.activeWorkspaceExecutionHostId &&
      previous.projects === state.projects &&
      previous.repos === state.repos &&
      previous.settings === state.settings &&
      selectWorktreesByRepo(previous) === selectWorktreesByRepo(state) &&
      selectFolderWorkspaces(previous) === selectFolderWorkspaces(state) &&
      previous.projectGroups === state.projectGroups
    ) {
      return last.context
    }
    const context = read(state, appPlatform, wslContext)
    last = {
      state: new WeakRef(state),
      context,
      appPlatform,
      wslAvailable: wslContext.wslAvailable,
      availableWslDistros: wslContext.availableWslDistros
    }
    return context
  }
}
