import type { AppState } from '@/store/types'
import { getLocalPreflightContext } from '@/runtime/hosts/preflight/local-preflight-context'
import { getLocalPreflightTarget } from '@/runtime/hosts/preflight/local-preflight-target'
import { localPreflightContextKey } from '@/runtime/hosts/preflight/local-preflight-context-key'
import { getProviderRuntimeContextKey } from '@/runtime/hosts/observations/provider-runtime-context'
import { getTaskPageRepoSourceContext } from '@/lib/work-items/task-repo-source-context'
import { taskSourceRuntimeTarget } from '@/lib/work-items/task-source-runtime-target'
import { isGitRepoKind } from '../../../shared/repository/repo-kind'
import type { Repo } from '../../../shared/repository/repo-types'
import type { RuntimeClientTarget } from '../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type {
  TaskProviderAvailability,
  TaskProviderConnections
} from '../../../shared/work-items/task-providers'

function isSameRuntimeTarget(left: RuntimeClientTarget, right: RuntimeClientTarget): boolean {
  return left.kind === 'environment'
    ? right.kind === 'environment' && left.environmentId === right.environmentId
    : right.kind === 'local'
}

/** Whether every repo routes its forge reads through the runtime whose CLIs preflight checked. */
function reposShareRuntime(repos: readonly Repo[], target: RuntimeClientTarget): boolean {
  return repos.every((repo) =>
    isSameRuntimeTarget(
      taskSourceRuntimeTarget(getTaskPageRepoSourceContext(repo, 'github')),
      target
    )
  )
}

// Why: a check from another runtime, project or WSL context is pending here, not a verdict.
function selectTaskProviderState(
  state: AppState,
  repos: readonly Repo[]
): { connections: TaskProviderConnections; preflightCurrent: boolean } {
  const providerRuntimeContextKey = getProviderRuntimeContextKey(state.settings)
  const preflightCurrent =
    state.preflightStatusContextKey === localPreflightContextKey(getLocalPreflightContext(state))
  const preflightSettled =
    preflightCurrent &&
    state.preflightStatusChecked &&
    !state.preflightStatusLoading &&
    !state.preflightStatusError &&
    // Why: gh/glab sign-in on one runtime says nothing about repos owned by another runtime.
    reposShareRuntime(repos, getLocalPreflightTarget(state))
  const gh = state.preflightStatus?.gh
  const glab = state.preflightStatus?.glab
  const connections = {
    ...(preflightSettled
      ? {
          github: gh?.installed === true && gh.authenticated === true,
          gitlab: glab?.installed === true && glab.authenticated === true
        }
      : {}),
    ...(state.linearStatusChecked && state.linearStatusContextKey === providerRuntimeContextKey
      ? { linear: state.linearStatus.connected === true }
      : {}),
    ...(state.jiraStatusChecked && state.jiraStatusContextKey === providerRuntimeContextKey
      ? { jira: state.jiraStatus.connected === true }
      : {})
  }
  return { connections, preflightCurrent }
}

// Pass the task repos in view; omitted, every git repo counts since any may be selected.
export function selectTaskProviderConnections(
  state: AppState,
  repos: readonly Repo[] = state.repos.filter(isGitRepoKind)
): TaskProviderConnections {
  return selectTaskProviderState(state, repos).connections
}

/** Task-source restore inputs; the legacy fallbacks also honor the current context. */
export function selectTaskProviderAvailability(state: AppState): TaskProviderAvailability {
  const { connections, preflightCurrent } = selectTaskProviderState(
    state,
    state.repos.filter(isGitRepoKind)
  )
  return {
    gitlabInstalled: preflightCurrent && state.preflightStatus?.glab?.installed === true,
    linearConnected: connections.linear === true,
    connected: connections
  }
}
