import { getGitHubRepoLookupIndex } from '../repositories/github-repo-lookup-index'
import { githubTaskBinding } from '@/lib/work-items/github/github-task-observation'
import type { AppState } from '../../types'
import type { RuntimeFocusSettings } from '../../../../../shared/github/cache/github-cache-key'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type {
  GitHubWorkItem,
  ListWorkItemsResult
} from '../../../../../shared/github/work-items/work-item-types'
import {
  getTaskSourceCacheScope,
  type TaskSourceContext
} from '../../../../../shared/work-items/task-source-context'
import {
  getRepoExecutionHostId,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { classifyGitHubUnavailable } from '../../../../../shared/github/api/api-availability'
import { callRuntimeRpc } from '../../../runtime/rpc/calls/runtime-rpc-call'
import { RuntimeRpcCallError } from '../../../runtime/rpc/calls/runtime-rpc-result'
import { getHostlessSourceRepoOwnerEnvironmentId } from '@/lib/workspace/ownership/repo-runtime-owner'
import {
  runtimeTargetForOwnerEnvironment,
  ipcOrRuntimeTargetForHostId
} from '@/runtime/rpc/targets/runtime-client-target'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { runtimeEnvironmentSupportsCapability } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import { GITHUB_VIEWER_PULL_REQUESTS_RUNTIME_CAPABILITY } from '../../../../../shared/work-items/task-source-runtime-capabilities'
import {
  GITHUB_VIEWER_PULL_REQUESTS_UPDATE_REQUIRED_MESSAGE,
  type ListViewerPullRequestsArgs,
  type ViewerPullRequestsResult
} from '../../../../../shared/github/work-items/viewer-pull-requests'
import { workItemsCacheKey, workItemsInflightRequestKey } from '../cache/cache-identity'
import type { Attempt } from '../sources/source-preference-ownership'
import { findRepoForGitHubOwner, getRuntimeRepoTarget } from '../repositories/repository-routing'

export type GitHubWorkItemRequestContext = {
  repoId: string
  repoPath: string
  target: GitHubWorkItemRequestTarget
}

export type GitHubWorkItemRequestTarget =
  | { kind: 'environment'; environmentId: string; runtimeRepoId: string }
  | { kind: 'local' }

type GitHubSourceRoutingState = Pick<AppState, 'settings' | 'repos'>

export type GitHubWorkItemsListArgs = {
  limit: number
  query?: string
  page?: number
  noCache?: true
  /** Local IPC only: a remote host gates its own reads. */
  wakeWslDistro?: boolean
}

export function settingsForGitHubRepoOwner(
  settings: AppState['settings'],
  repo: Pick<Repo, 'connectionId' | 'executionHostId'> | undefined
): RuntimeFocusSettings {
  if (!repo) {
    return settings
  }
  const parsed = parseExecutionHostId(getRepoExecutionHostId(repo))
  // Why: local and SSH-owned GitHub lookups run on the desktop client; host focus must not redirect them to the selected runtime.
  return withActiveRuntimeEnvironmentId(
    settings,
    parsed?.kind === 'runtime' ? parsed.environmentId : null
  )
}

function withActiveRuntimeEnvironmentId(
  settings: AppState['settings'],
  activeRuntimeEnvironmentId: string | null
): RuntimeFocusSettings {
  return settings ? { ...settings, activeRuntimeEnvironmentId } : { activeRuntimeEnvironmentId }
}

function settingsForGitHubTaskSource(
  state: GitHubSourceRoutingState,
  repo: Pick<Repo, 'id'> | undefined,
  sourceContext: TaskSourceContext
): RuntimeFocusSettings {
  const sourceHost = parseExecutionHostId(sourceContext.hostId)
  return withActiveRuntimeEnvironmentId(
    state.settings,
    sourceHost?.kind === 'runtime'
      ? sourceHost.environmentId
      : getHostlessSourceRepoOwnerEnvironmentId(state.repos, repo?.id)
  )
}

/** A source names its host even when two registered copies share an id and path. */
export function findGitHubWorkItemRepo(
  state: Partial<Pick<AppState, 'repos'>>,
  repoId: string,
  repoPath: string,
  source?: TaskSourceContext | null
): Repo | undefined {
  return source?.provider === 'github'
    ? getGitHubRepoLookupIndex(state.repos).findOnHost(source.hostId, repoId, repoPath)
    : findRepoForGitHubOwner(state, repoId, repoPath)
}

export function getWorkItemsCacheKeyForOwner(
  state: Partial<Pick<AppState, 'repos' | 'settings'>>,
  repoId: string,
  limit: number,
  query: string,
  repoPath?: string
): string {
  const repo = findRepoForGitHubOwner(state, repoId, repoPath ?? '')
  // Why canonical: an SSH row may carry only connectionId, and an unstamped row is local, not focus.
  return workItemsCacheKey(
    repoId,
    limit,
    query,
    repo ? getRepoExecutionHostId(repo) : undefined,
    repo && githubTaskBinding(repo)
  )
}

export function getGitHubWorkItemSourceHostId(
  repo: Pick<Repo, 'connectionId' | 'executionHostId'> | undefined,
  sourceContext?: TaskSourceContext | null
): ExecutionHostId | undefined {
  if (sourceContext?.provider === 'github') {
    return sourceContext.hostId
  }
  return repo ? getRepoExecutionHostId(repo) : undefined
}

/** The host whose row a fetch read, never the focused server: items carry it to their actions. */
export function getGitHubWorkItemRowHostId(
  state: Partial<Pick<AppState, 'repos'>>,
  repoId: string,
  repoPath: string,
  sourceContext?: TaskSourceContext | null
): ExecutionHostId | undefined {
  const sourceHostId = sourceContext?.provider === 'github' ? sourceContext.hostId : undefined
  const rows = state.repos?.filter((entry) => entry.id === repoId) ?? []
  // Why not by id alone: a twin would resolve to whichever row is listed first.
  const row =
    rows.find((entry) => getRepoExecutionHostId(entry) === sourceHostId) ??
    rows.find((entry) => entry.path === repoPath) ??
    (rows.length === 1 ? rows[0] : undefined)
  return row ? getRepoExecutionHostId(row) : sourceHostId
}

export function getGitHubWorkItemSourceCacheScope(
  repo: Pick<Repo, 'connectionId' | 'executionHostId'> | undefined,
  sourceContext?: TaskSourceContext | null
): string | undefined {
  if (sourceContext?.provider === 'github') {
    return getTaskSourceCacheScope(sourceContext)
  }
  return getGitHubWorkItemSourceHostId(repo, sourceContext)
}

export function getGitHubRepoSourceSettings(
  state: GitHubSourceRoutingState,
  repo: Pick<Repo, 'id' | 'connectionId' | 'executionHostId'> | undefined,
  sourceContext?: TaskSourceContext | null
): RuntimeFocusSettings {
  if (sourceContext?.provider === 'github') {
    return settingsForGitHubTaskSource(state, repo, sourceContext)
  }
  return settingsForGitHubRepoOwner(state.settings, repo)
}

/** Use row-less task source host, else repo owner. Local/SSH/unknown repos use desktop credentials; never follow focused runtime (main refuses unowned repos). */
export function getGitHubSourceTarget(
  state: Pick<AppState, 'repos'>,
  repo: Pick<Repo, 'id' | 'connectionId' | 'executionHostId'> | undefined,
  sourceContext?: TaskSourceContext | null
): RuntimeClientTarget {
  if (sourceContext?.provider === 'github') {
    const sourceHost = parseExecutionHostId(sourceContext.hostId)
    return runtimeTargetForOwnerEnvironment(
      sourceHost?.kind === 'runtime'
        ? sourceHost.environmentId
        : getHostlessSourceRepoOwnerEnvironmentId(state.repos, repo?.id)
    )
  }
  return (
    (repo ? ipcOrRuntimeTargetForHostId(getRepoExecutionHostId(repo)) : null) ?? { kind: 'local' }
  )
}

export function getGitHubWorkItemRequestContext(
  state: AppState,
  requestTarget: RuntimeClientTarget,
  repoId: string,
  repoPath: string,
  sourceContext?: TaskSourceContext | null
): GitHubWorkItemRequestContext {
  if (sourceContext?.provider === 'github') {
    const parsedHost = parseExecutionHostId(sourceContext.hostId)
    if (parsedHost?.kind === 'runtime') {
      return {
        repoId,
        repoPath,
        target: {
          kind: 'environment',
          environmentId: parsedHost.environmentId,
          runtimeRepoId: sourceContext.repoId ?? repoId
        }
      }
    }
  }
  const runtimeRepo = getRuntimeRepoTarget(state, { repoId, repoPath }, requestTarget)
  return {
    repoId,
    repoPath,
    target: runtimeRepo
      ? {
          kind: 'environment',
          environmentId: runtimeRepo.target.environmentId,
          runtimeRepoId: runtimeRepo.repo.id
        }
      : { kind: 'local' }
  }
}

/** fetchWorkItems' dedupe key, also awaited by count discovery. A retired owner's request delivers nothing, so it is
 * keyed by the owner lifetime it was captured under and a later caller never joins it. */
export function getWorkItemsInflightKey(
  state: AppState,
  cacheKey: string,
  target: GitHubWorkItemRequestTarget,
  attempt: Pick<Attempt, 'binding' | 'context'>
): string {
  const binding = attempt.binding ? state.githubTaskCache.bindingIdentity(attempt.binding) : ''
  return `${workItemsInflightRequestKey(cacheKey, target)}::${binding}::${attempt.context ?? ''}`
}

export function listGitHubWorkItemsForRepo(
  context: GitHubWorkItemRequestContext,
  args: GitHubWorkItemsListArgs
): Promise<ListWorkItemsResult<Omit<GitHubWorkItem, 'repoId'>>> {
  if (context.target.kind === 'environment') {
    const { wakeWslDistro: _wake, ...remoteArgs } = args
    return callRuntimeRpc<ListWorkItemsResult<Omit<GitHubWorkItem, 'repoId'>>>(
      { kind: 'environment', environmentId: context.target.environmentId },
      'github.listWorkItems',
      {
        repo: context.target.runtimeRepoId,
        ...remoteArgs
      },
      { timeoutMs: 30_000 }
    )
  }
  return window.api.gh.listWorkItems({
    repoPath: context.repoPath,
    repoId: context.repoId,
    ...args
  })
}

/** All of GitHub: the repo only selects the account, host and runtime the search runs as. */
export async function listGitHubViewerPullRequestsForRepo(
  context: GitHubWorkItemRequestContext,
  args: Omit<ListViewerPullRequestsArgs, 'repoPath' | 'repoId'>
): Promise<ViewerPullRequestsResult> {
  if (context.target.kind === 'environment') {
    const { wakeWslDistro: _wake, ...remoteArgs } = args
    if (
      !(await runtimeEnvironmentSupportsCapability(
        context.target.environmentId,
        GITHUB_VIEWER_PULL_REQUESTS_RUNTIME_CAPABILITY
      ))
    ) {
      throw new Error(GITHUB_VIEWER_PULL_REQUESTS_UPDATE_REQUIRED_MESSAGE)
    }
    return callRuntimeRpc<ViewerPullRequestsResult>(
      { kind: 'environment', environmentId: context.target.environmentId },
      'github.listViewerPullRequests',
      { repo: context.target.runtimeRepoId, ...remoteArgs },
      { timeoutMs: 30_000 }
    )
  }
  return window.api.gh.listViewerPullRequests({
    repoPath: context.repoPath,
    repoId: context.repoId,
    ...args
  })
}

export function countGitHubWorkItemsForRepo(
  context: GitHubWorkItemRequestContext,
  args: { query?: string; wakeWslDistro?: boolean }
): Promise<number> {
  if (context.target.kind === 'environment') {
    const { wakeWslDistro: _wake, ...remoteArgs } = args
    return callRuntimeRpc<number>(
      { kind: 'environment', environmentId: context.target.environmentId },
      'github.countWorkItems',
      {
        repo: context.target.runtimeRepoId,
        ...remoteArgs
      },
      { timeoutMs: 30_000 }
    )
  }
  return window.api.gh.countWorkItems({
    repoPath: context.repoPath,
    repoId: context.repoId,
    ...args
  })
}

export function isGitHubUnavailableWorkItemsError(error: unknown): boolean {
  // Only runtime_error came from the GitHub method; transport timeouts/unavailability are not GitHub faults.
  if (error instanceof RuntimeRpcCallError && error.code !== 'runtime_error') {
    return false
  }
  const message = error instanceof Error ? error.message : String(error)
  return classifyGitHubUnavailable(message) !== null
}
