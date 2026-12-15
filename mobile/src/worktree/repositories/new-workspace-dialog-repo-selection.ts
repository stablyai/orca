import {
  canonicalExecutionHostId,
  getRepoExecutionHostId,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
import { isRepoHiddenFromProjects } from '../../../../src/shared/project/catalog/hidden-projects'

type MobileNewWorkspaceDialogRepo = {
  id: string
  connectionId?: string | null
  executionHostId?: ExecutionHostId | null
  hiddenAt?: number
}

// Repo ids are unique per host, not globally.
export function isSameMobileWorkspaceRepo(
  a: MobileNewWorkspaceDialogRepo,
  b: MobileNewWorkspaceDialogRepo
): boolean {
  return a.id === b.id && getRepoExecutionHostId(a) === getRepoExecutionHostId(b)
}

export function refreshMobileNewWorkspaceDialogSelectedRepo<T extends MobileNewWorkspaceDialogRepo>(
  repos: readonly T[],
  current: T | null
): T | null {
  if (!current) {
    return null
  }
  return repos.find((repo) => isSameMobileWorkspaceRepo(repo, current)) ?? null
}

/**
 * Decides when New Workspace repo auto-selection has settled so initial agent detection runs once
 * with the resolved repoId, while still unblocking when there are 0 repos or discovery fails/times out.
 */
export function resolveNewWorkspaceRepoSelectionGate<T extends MobileNewWorkspaceDialogRepo>(args: {
  visible: boolean
  hasClient: boolean
  repos: readonly T[]
  selectedRepo: T | null
  initialRepoId?: string
  initialRepoHost?: ExecutionHostId
  desktopFetchSettled: boolean
  serverHostIds: readonly ExecutionHostId[]
  loadedServerHostIds: ReadonlySet<ExecutionHostId>
  relayWaitTimedOut: boolean
}): {
  initialMatch: T | null
  waitingForRelayServers: boolean
  selectionSettled: boolean
} {
  const {
    visible,
    hasClient,
    repos,
    selectedRepo,
    initialRepoId,
    initialRepoHost,
    desktopFetchSettled,
    serverHostIds,
    loadedServerHostIds,
    relayWaitTimedOut
  } = args
  const initialMatch =
    initialRepoId != null
      ? (repos.find(
          (repo) => repo.id === initialRepoId && getRepoExecutionHostId(repo) === initialRepoHost
        ) ?? null)
      : null
  const isRuntimeInitialHost =
    initialRepoHost != null && parseExecutionHostId(initialRepoHost)?.kind === 'runtime'
  const initialServerKey = isRuntimeInitialHost
    ? (serverHostIds.find(
        (id) => canonicalExecutionHostId(id) === canonicalExecutionHostId(initialRepoHost)
      ) ?? null)
    : null
  const hasAutoSelectCandidate = repos.some((repo) => !isRepoHiddenFromProjects(repo))
  const allServersResolved =
    !hasClient || relayWaitTimedOut || serverHostIds.every((id) => loadedServerHostIds.has(id))
  const runtimeInitialResolved =
    !hasClient ||
    relayWaitTimedOut ||
    (initialServerKey !== null && loadedServerHostIds.has(initialServerKey))
  const waitingForRelayServers =
    visible &&
    !selectedRepo &&
    hasClient &&
    (initialRepoId != null
      ? initialMatch === null && isRuntimeInitialHost && !runtimeInitialResolved
      : !hasAutoSelectCandidate && desktopFetchSettled && !allServersResolved)
  const selectionSettled =
    selectedRepo !== null ||
    (visible &&
      (initialRepoId != null
        ? initialMatch === null &&
          (isRuntimeInitialHost ? runtimeInitialResolved : !hasClient || desktopFetchSettled)
        : !hasAutoSelectCandidate && (!hasClient || desktopFetchSettled) && allServersResolved))

  return { initialMatch, waitingForRelayServers, selectionSettled }
}
