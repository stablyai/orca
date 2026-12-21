import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import { parseWslUncPath } from '../../../../../shared/file-access/wsl-paths'
import { deriveGlobalWindowsRuntimeDefaultFromLegacySettings } from '../../../../../shared/execution-host/project-runtime-legacy-migration'
import { getWorkspaceRuntimePreference } from '../../../../../shared/execution-host/project-runtime-preference'
import { resolveProjectExecutionRuntime } from '../../../../../shared/execution-host/project-execution-runtime'
import type { ProjectExecutionRuntimeResolution } from '../../../../../shared/execution-host/project-execution-runtime'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../../shared/execution-host/execution-host'
import { parseWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { projectMatchesRepo } from '../../../../../shared/project/project-repo-match'
import { getIndexedRepoMap, getIndexedReposById } from '@/store/repos/repository-catalog-index'
import { defaultScopeHost } from '../selection/default-creation-host'
import { getLocalProjectRuntimeWorkspace } from '../wsl/local-project-runtime-workspace'
import { getMultiRepoFolder, getMultiRepoFolderRuntime } from './local-folder-runtime-context'
import { getActiveWorkspaceOwnerTarget } from '../../../lib/workspace/ownership/resolved-worktree-execution-host'
import { getEnvironmentRuntimeContextKey } from '../observations/provider-runtime-context'
import { getRendererAppPlatform } from '../../../app-shell/platform/renderer-app-platform'
import {
  getProjectRuntimePreflightContext,
  getCachedLocalProjectRuntimeWslContext,
  getWslPreflightContext
} from './local-preflight-context-cache'
import type {
  LocalProjectRuntimeWslContext,
  LocalPreflightContext
} from './local-preflight-context-cache'
import './local-preflight-context-key'
import type { AppState } from '@/store/types'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../shared/worktree/types'

type LocalProjectRuntimeState = Pick<
  AppState,
  'activeRepoId' | 'activeWorktreeId' | 'projects' | 'repos' | 'settings' | 'worktreesByRepo'
> &
  Partial<Pick<AppState, 'folderWorkspaces' | 'projectGroups'>>

// Reuse fallback identities so WeakMap slice indexes hit instead of rebuilding on every read.
const EMPTY_REPOS: AppState['repos'] = []

/** Extracts a WSL distribution name from supported UNC path forms. */
export function getWslDistroFromPath(path?: string | null): string | null {
  return path ? (parseWslUncPath(path)?.distro ?? null) : null
}

import type { LocalRuntimeProjectLookup } from './local-runtime-project-lookup'
export {
  createLocalRuntimeProjectLookup,
  type LocalRuntimeProjectLookup
} from './local-runtime-project-lookup'

export function getLocalProjectExecutionRuntimeContext(
  state: LocalProjectRuntimeState,
  worktreeId?: string | null,
  appPlatform: NodeJS.Platform = getRendererAppPlatform(),
  wslContext: LocalProjectRuntimeWslContext = {},
  resolvedTarget?: {
    worktree: Pick<Worktree, 'repoId' | 'projectId' | 'path' | 'hostId'>
    repo: Pick<Repo, 'id' | 'path' | 'connectionId' | 'executionHostId'>
  },
  projectLookup?: LocalRuntimeProjectLookup
): ProjectExecutionRuntimeResolution | undefined {
  if (appPlatform !== 'win32' || worktreeId === FLOATING_TERMINAL_WORKTREE_ID) {
    return undefined
  }
  const worktree = resolvedTarget?.worktree ?? getLocalProjectRuntimeWorkspace(state, worktreeId)
  if (
    !worktree &&
    parseWorkspaceKey(worktreeId ?? state.activeWorktreeId ?? '')?.type === 'folder'
  ) {
    return getMultiRepoFolderRuntime(state, worktreeId, appPlatform, wslContext)
  }
  const repo = resolvedTarget?.repo ?? getLocalRuntimeRepoForWorktree(state, worktree)
  if (!isLocalRuntimeRepo(repo) || !isLocalRuntimeWorktree(worktree)) {
    return undefined
  }
  const projectId = resolvedTarget
    ? (resolvedTarget.worktree.projectId ?? resolvedTarget.worktree.repoId)
    : getLocalPreflightProjectId(state, worktreeId)
  const project = projectLookup
    ? projectLookup(projectId, repo.id)
    : getLocalRuntimeProject(state, projectId, repo.id)
  const projectRuntimePreference = getWorkspaceRuntimePreference(
    project?.localWindowsRuntimePreference,
    worktree?.path ?? repo?.path
  )

  return resolveProjectExecutionRuntime({
    appPlatform,
    projectId,
    projectRuntimePreference,
    globalWindowsRuntimeDefault:
      state.settings?.localWindowsRuntimeDefault ??
      deriveGlobalWindowsRuntimeDefaultFromLegacySettings(state.settings).defaultRuntime,
    wslAvailable: wslContext.wslAvailable,
    availableWslDistros: wslContext.availableWslDistros
  })
}

export function getGlobalWindowsExecutionRuntimeContext(
  state: LocalProjectRuntimeState,
  worktreeId?: string | null,
  appPlatform: NodeJS.Platform = getRendererAppPlatform(),
  wslContext: LocalProjectRuntimeWslContext = {}
): ProjectExecutionRuntimeResolution | undefined {
  if (
    appPlatform !== 'win32' ||
    worktreeId ||
    state.activeRepoId ||
    state.activeWorktreeId ||
    !state.settings?.localWindowsRuntimeDefault
  ) {
    return undefined
  }
  return resolveProjectExecutionRuntime({
    appPlatform: 'win32',
    projectId: getLocalPreflightProjectId(state, worktreeId),
    projectRuntimePreference: { kind: 'inherit-global' },
    globalWindowsRuntimeDefault: state.settings.localWindowsRuntimeDefault,
    ...wslContext
  })
}

export function getLocalRepoProjectExecutionRuntimeContext(
  state: LocalProjectRuntimeState,
  repoId: string | null | undefined,
  appPlatform: NodeJS.Platform = getRendererAppPlatform(),
  wslContext: LocalProjectRuntimeWslContext = {}
): ProjectExecutionRuntimeResolution | undefined {
  if (appPlatform !== 'win32' || !repoId) {
    return undefined
  }

  const repo = getIndexedReposById(state.repos ?? EMPTY_REPOS, repoId).find(isLocalRuntimeRepo)
  if (!repo) {
    return undefined
  }
  const project = getLocalRuntimeProject(state, repoId, repo.id)
  const projectId = project?.id ?? repoId
  const projectRuntimePreference = getWorkspaceRuntimePreference(
    project?.localWindowsRuntimePreference,
    repo?.path
  )

  return resolveProjectExecutionRuntime({
    appPlatform,
    projectId,
    projectRuntimePreference,
    globalWindowsRuntimeDefault:
      state.settings?.localWindowsRuntimeDefault ??
      deriveGlobalWindowsRuntimeDefaultFromLegacySettings(state.settings).defaultRuntime,
    wslAvailable: wslContext.wslAvailable,
    availableWslDistros: wslContext.availableWslDistros
  })
}

export function getLocalPreflightContext(
  state: AppState,
  appPlatform: NodeJS.Platform = getRendererAppPlatform(),
  wslContext: LocalProjectRuntimeWslContext = getCachedLocalProjectRuntimeWslContext()
): LocalPreflightContext {
  // Why: forge CLIs are checked on the focused workspace's owner, else the default scope host.
  const host = getActiveWorkspaceOwnerTarget(state) ?? defaultScopeHost(state.settings)
  if (host.kind === 'environment') {
    return { runtimeContextKey: getEnvironmentRuntimeContextKey(host.environmentId) }
  }
  const projectRuntime = getLocalProjectExecutionRuntimeContext(
    state,
    undefined,
    appPlatform,
    wslContext
  )
  if (projectRuntime) {
    return getProjectRuntimePreflightContext(projectRuntime)
  }
  const wslDistro = getLocalPreflightWslDistro(state)
  return wslDistro ? getWslPreflightContext(wslDistro) : undefined
}

export type LocalAgentInventoryScope = string | { repoId: string } | null

export function getLocalAgentPreflightContext(
  state: AppState,
  appPlatform: NodeJS.Platform = getRendererAppPlatform(),
  wslContext: LocalProjectRuntimeWslContext = getCachedLocalProjectRuntimeWslContext(),
  scope?: LocalAgentInventoryScope
): LocalPreflightContext {
  if (scope && typeof scope === 'object') {
    const runtime = getLocalRepoProjectExecutionRuntimeContext(
      state,
      scope.repoId,
      appPlatform,
      wslContext
    )
    return runtime ? getProjectRuntimePreflightContext(runtime) : undefined
  }
  const worktreeId = scope
  // Why: Floating owns native host authority and must not inherit any agent runtime fallback.
  if (worktreeId === FLOATING_TERMINAL_WORKTREE_ID) {
    return undefined
  }
  const projectRuntime = getLocalProjectExecutionRuntimeContext(
    state,
    worktreeId,
    appPlatform,
    wslContext
  )
  if (projectRuntime) {
    return getProjectRuntimePreflightContext(projectRuntime)
  }

  // Global Agents settings can precede project activation; respect local Windows/WSL defaults independently of remote focus (#18837).
  const globalRuntime = getGlobalWindowsExecutionRuntimeContext(
    !worktreeId && isActiveWorkspaceOnAnotherHost(state)
      ? { ...state, activeRepoId: null, activeWorktreeId: null }
      : state,
    worktreeId,
    appPlatform,
    wslContext
  )
  if (globalRuntime) {
    return getProjectRuntimePreflightContext(globalRuntime)
  }

  const explicitAgentRuntime = appPlatform === 'win32' ? state.settings?.localAgentRuntime : null
  if (explicitAgentRuntime === 'host') {
    return getProjectRuntimePreflightContext(
      resolveProjectExecutionRuntime({
        appPlatform: 'win32',
        projectId: getLocalPreflightProjectId(state, worktreeId),
        projectRuntimePreference: { kind: 'windows-host' },
        globalWindowsRuntimeDefault: deriveGlobalWindowsRuntimeDefaultFromLegacySettings(
          state.settings
        ).defaultRuntime
      })
    )
  }
  if (explicitAgentRuntime === 'wsl') {
    const explicitDistro = state.settings?.localAgentWslDistro?.trim()
    if (explicitDistro) {
      return getProjectRuntimePreflightContext(
        resolveProjectExecutionRuntime({
          appPlatform: 'win32',
          projectId: getLocalPreflightProjectId(state, worktreeId),
          projectRuntimePreference: { kind: 'wsl', distro: explicitDistro },
          globalWindowsRuntimeDefault: deriveGlobalWindowsRuntimeDefaultFromLegacySettings(
            state.settings
          ).defaultRuntime
        })
      )
    }
    return getProjectRuntimePreflightContext(
      resolveProjectExecutionRuntime({
        appPlatform: 'win32',
        projectId: getLocalPreflightProjectId(state, worktreeId),
        projectRuntimePreference: { kind: 'inherit-global' },
        globalWindowsRuntimeDefault: deriveGlobalWindowsRuntimeDefaultFromLegacySettings(
          state.settings
        ).defaultRuntime
      })
    )
  }

  const wslDistro = getLocalPreflightWslDistro(state, worktreeId)
  if (wslDistro) {
    return getWslPreflightContext(wslDistro)
  }
  return undefined
}

function isActiveWorkspaceOnAnotherHost(state: AppState): boolean {
  const activeWorktree = getLocalProjectRuntimeWorkspace(state, undefined)
  const repo = getLocalRuntimeRepoForWorktree(state, activeWorktree)
  return Boolean(repo) && (!isLocalRuntimeRepo(repo) || !isLocalRuntimeWorktree(activeWorktree))
}

function getLocalPreflightWslDistro(
  state: LocalProjectRuntimeState,
  worktreeId?: string | null
): string | null {
  const activeWorktree = getLocalProjectRuntimeWorkspace(state, worktreeId)
  const repo = getLocalRuntimeRepoForWorktree(state, activeWorktree)
  if (!isLocalRuntimeRepo(repo) || !isLocalRuntimeWorktree(activeWorktree)) {
    return getWslDistroFromPath(getMultiRepoFolder(state, worktreeId)?.folderPath)
  }
  return getWslDistroFromPath(activeWorktree?.path ?? repo.path)
}

function getLocalRuntimeRepoForWorktree(
  state: LocalProjectRuntimeState,
  worktree?: Pick<Worktree, 'repoId' | 'hostId'> | null
): Pick<Repo, 'id' | 'path' | 'connectionId' | 'executionHostId'> | undefined {
  if (!worktree && parseWorkspaceKey(state.activeWorktreeId ?? '')?.type === 'folder') {
    return undefined
  }
  const repoId = worktree?.repoId ?? state.activeRepoId
  if (worktree) {
    const repos = getIndexedReposById(state.repos ?? EMPTY_REPOS, worktree.repoId).filter(
      (repo) => !worktree.hostId || getRepoExecutionHostId(repo) === worktree.hostId
    )
    return repos.length === 1 ? repos[0] : undefined
  }
  return repoId ? getIndexedRepoMap(state.repos ?? EMPTY_REPOS).get(repoId) : undefined
}

function isLocalRuntimeRepo(
  repo?: Pick<Repo, 'connectionId' | 'executionHostId'> | null
): repo is Pick<Repo, 'id' | 'path' | 'connectionId' | 'executionHostId'> {
  return !!repo && getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID
}

function isLocalRuntimeWorktree(worktree?: Pick<Worktree, 'hostId'> | null): boolean {
  return !worktree?.hostId || worktree.hostId === LOCAL_EXECUTION_HOST_ID
}

function getLocalRuntimeProject(
  state: LocalProjectRuntimeState,
  projectId: string,
  repoId: string
) {
  return state.projects?.find(
    (entry) => entry.id === projectId || projectMatchesRepo(entry, repoId)
  )
}

function getLocalPreflightProjectId(
  state: LocalProjectRuntimeState,
  worktreeId?: string | null
): string {
  const activeWorktree = getLocalProjectRuntimeWorkspace(state, worktreeId)
  return (
    activeWorktree?.projectId ?? activeWorktree?.repoId ?? state.activeRepoId ?? 'local-project'
  )
}
