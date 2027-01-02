import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import type { AppState } from '../../../types'
import {
  isRemovedRuntimeEnvironmentId,
  isRemovedRuntimeHostId
} from '../../../host-catalog/removed-runtime-host-rows'
import {
  isWorkspaceSpaceOwnedByEnvironments,
  omitRemovedRuntimeHostsFromAnalysis
} from '../../workspace-cleanup/workspace-space-scope'

type RuntimeHostCacheState = Pick<
  AppState,
  | 'agentSenderPublicationsByHost'
  | 'browserSessionProfilesByHostId'
  | 'worktreeCatalogVersionByRepoHost'
  | 'worktreeCatalogAuthorityByRepoHost'
> &
  Partial<
    Pick<
      AppState,
      | 'browserSessionProfilesCompleteByHostId'
      | 'workspaceSpaceAnalysis'
      | 'workspaceSpaceScopeKey'
      | 'workspaceSpaceScanProgress'
      | 'workspaceSpaceScanError'
      | 'workspaceSpaceScanning'
      | 'workspaceSpaceMeasurements'
    >
  >

/** `record` without the keys `drop` names, or the same object when it names none. */
function omitKeysWhere<R extends object>(record: R, drop: (key: string) => boolean): R {
  let next: R | null = null
  for (const key of Object.keys(record)) {
    if (drop(key)) {
      next ??= { ...record }
      Reflect.deleteProperty(next, key)
    }
  }
  return next ?? record
}

const RUNTIME_PREFIX = 'runtime:'

/** Catalog version and authority keys are `repoId\0hostId`. */
function repoHostKeyHost(key: string): string | null {
  const split = key.indexOf('\0')
  return split === -1 ? null : key.slice(split + 1)
}

/**
 * Host-keyed caches a removed runtime host (or a WSL host its removed machine relayed) would
 * otherwise keep for the rest of the run: its agent sender publications, its browser profile list,
 * and its repos' catalog versions and authorities. Returns null when none holds such a key.
 */
export function pruneRemovedRuntimeHostCaches(
  state: RuntimeHostCacheState,
  removedEnvironmentIds: ReadonlySet<string>
): Partial<RuntimeHostCacheState> | null {
  const removedHost = (hostId: string | null): boolean =>
    isRemovedRuntimeHostId(hostId, removedEnvironmentIds)
  const removedRepoHost = (key: string): boolean => removedHost(repoHostKeyHost(key))
  // Sender publications are keyed `runtime:${environmentId}` unencoded, so a relayed WSL host's
  // key (`runtime:relayed-wsl:<machine>:wsl%3Aubuntu`) does not parse as a host id; it is matched
  // by its environment id as written, besides any canonical key.
  const removedSenderHost = (key: string): boolean =>
    removedHost(key) ||
    (key.startsWith(RUNTIME_PREFIX) &&
      isRemovedRuntimeEnvironmentId(key.slice(RUNTIME_PREFIX.length), removedEnvironmentIds))
  const agentSenderPublicationsByHost = omitKeysWhere(
    state.agentSenderPublicationsByHost,
    removedSenderHost
  )
  const browserSessionProfilesByHostId = omitKeysWhere(
    state.browserSessionProfilesByHostId,
    removedHost
  )
  const browserSessionProfilesCompleteByHostId = state.browserSessionProfilesCompleteByHostId
    ? omitKeysWhere(state.browserSessionProfilesCompleteByHostId, removedHost)
    : undefined
  const worktreeCatalogVersionByRepoHost = omitKeysWhere(
    state.worktreeCatalogVersionByRepoHost,
    removedRepoHost
  )
  const worktreeCatalogAuthorityByRepoHost = omitKeysWhere(
    state.worktreeCatalogAuthorityByRepoHost,
    removedRepoHost
  )
  const workspaceSpaceHasRemovedHost = isWorkspaceSpaceOwnedByEnvironments(
    state,
    removedEnvironmentIds
  )
  const workspaceSpacePatch = workspaceSpaceHasRemovedHost
    ? isWebClientLocation()
      ? {
          workspaceSpaceAnalysis: null,
          workspaceSpaceScopeKey: null,
          workspaceSpaceScanProgress: null,
          workspaceSpaceScanError: null,
          workspaceSpaceScanning: false,
          workspaceSpaceMeasurements: []
        }
      : {
          workspaceSpaceAnalysis: state.workspaceSpaceAnalysis
            ? omitRemovedRuntimeHostsFromAnalysis(
                state.workspaceSpaceAnalysis,
                removedEnvironmentIds
              )
            : null
        }
    : {}
  const patch: Partial<RuntimeHostCacheState> = {
    ...(agentSenderPublicationsByHost !== state.agentSenderPublicationsByHost
      ? { agentSenderPublicationsByHost }
      : {}),
    ...(browserSessionProfilesByHostId !== state.browserSessionProfilesByHostId
      ? { browserSessionProfilesByHostId }
      : {}),
    ...(browserSessionProfilesCompleteByHostId !== state.browserSessionProfilesCompleteByHostId
      ? { browserSessionProfilesCompleteByHostId }
      : {}),
    ...(worktreeCatalogVersionByRepoHost !== state.worktreeCatalogVersionByRepoHost
      ? { worktreeCatalogVersionByRepoHost }
      : {}),
    ...(worktreeCatalogAuthorityByRepoHost !== state.worktreeCatalogAuthorityByRepoHost
      ? { worktreeCatalogAuthorityByRepoHost }
      : {}),
    ...workspaceSpacePatch
  }
  return Object.keys(patch).length > 0 ? patch : null
}

/** Repos that left `repos` in this removal: listed there, with no owner left on any host. */
export function retiredRepoIdsOf(
  repos: readonly { id: string }[],
  ownerlessRepoIds: ReadonlySet<string>
): ReadonlySet<string> {
  return new Set(repos.map((repo) => repo.id).filter((repoId) => ownerlessRepoIds.has(repoId)))
}

/**
 * Drops a repo's now-empty row list once the repo itself has left `repos` with no owner left: the
 * key would otherwise read as "listed, no worktrees" if the same repo comes back on a re-pair. A
 * repo still served by another host keeps its empty key, which there means exactly that.
 */
export function dropEmptyRowsOfRetiredRepos<T>(
  rowsByRepo: Record<string, T[]>,
  retiredRepoIds: ReadonlySet<string>
): Record<string, T[]> {
  return omitKeysWhere(
    rowsByRepo,
    (repoId) => retiredRepoIds.has(repoId) && rowsByRepo[repoId].length === 0
  )
}

/** Detected listings holding only the repos that still have rows, each with its kept rows. */
export function withDetectedRows<L extends { worktrees: readonly unknown[] }>(
  detected: Record<string, L>,
  rowsByRepo: Record<string, L['worktrees']>
): Record<string, L> {
  return Object.fromEntries(
    Object.entries(detected).flatMap(([repoId, result]) =>
      rowsByRepo[repoId] ? [[repoId, { ...result, worktrees: rowsByRepo[repoId] }]] : []
    )
  )
}
