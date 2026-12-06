import type { AppState } from '../../../types'
import {
  isRemovedRuntimeHostId,
  omitRuntimeHostedRecordEntries
} from '../../../host-catalog/removed-runtime-host-rows'
import { omitRecordKeys } from './record-key-omission'

type RuntimeHostMetadataState = Pick<
  AppState,
  | 'repoCatalogByHost'
  | 'folderWorkspaceCatalogByHost'
  | 'worktreeVisibilityDefaultsByHost'
  | 'worktreeVisibilityDefaultsSupportedRuntimeEnvironmentId'
  | 'worktreeVisibilitySourceDefaultsSupportedRuntimeEnvironmentId'
>

/** Drops removed runtime host entries from host-keyed catalog and visibility metadata; returns null when unchanged. */
export function pruneRemovedRuntimeHostMetadata(
  state: RuntimeHostMetadataState,
  removedEnvironmentIds: ReadonlySet<string>
): Partial<RuntimeHostMetadataState> | null {
  const repoCatalogByHost = omitRuntimeHostedRecordEntries(
    state.repoCatalogByHost,
    removedEnvironmentIds
  )
  const folderWorkspaceCatalogByHost = omitRuntimeHostedRecordEntries(
    state.folderWorkspaceCatalogByHost,
    removedEnvironmentIds
  )
  const worktreeVisibilityDefaultsByHost = omitRuntimeHostedRecordEntries(
    state.worktreeVisibilityDefaultsByHost,
    removedEnvironmentIds
  )
  const repoCatalogChanged = repoCatalogByHost !== state.repoCatalogByHost
  const folderCatalogChanged = folderWorkspaceCatalogByHost !== state.folderWorkspaceCatalogByHost
  const visibilityDefaultsChanged =
    worktreeVisibilityDefaultsByHost !== state.worktreeVisibilityDefaultsByHost
  const visibilitySupportChanged = removedEnvironmentIds.has(
    state.worktreeVisibilityDefaultsSupportedRuntimeEnvironmentId ?? ''
  )
  const visibilitySourceSupportChanged = removedEnvironmentIds.has(
    state.worktreeVisibilitySourceDefaultsSupportedRuntimeEnvironmentId ?? ''
  )
  if (
    !repoCatalogChanged &&
    !folderCatalogChanged &&
    !visibilityDefaultsChanged &&
    !visibilitySupportChanged &&
    !visibilitySourceSupportChanged
  ) {
    return null
  }
  return {
    ...(repoCatalogChanged ? { repoCatalogByHost } : {}),
    ...(folderCatalogChanged ? { folderWorkspaceCatalogByHost } : {}),
    ...(visibilityDefaultsChanged ? { worktreeVisibilityDefaultsByHost } : {}),
    ...(visibilitySupportChanged
      ? { worktreeVisibilityDefaultsSupportedRuntimeEnvironmentId: null }
      : {}),
    ...(visibilitySourceSupportChanged
      ? { worktreeVisibilitySourceDefaultsSupportedRuntimeEnvironmentId: null }
      : {})
  }
}

/** Drop removed runtime hosts from session-partition ownership and browser close-intent maps. */
export function pruneRemovedHostSessionOwnership(
  state: AppState,
  removed: ReadonlySet<string>
): Partial<AppState> | null {
  let nextContestedPrimary = state.contestedPrimaryHostBySessionKey
  for (const [key, hostId] of Object.entries(state.contestedPrimaryHostBySessionKey ?? {})) {
    if (!isRemovedRuntimeHostId(hostId, removed)) {
      continue
    }
    if (nextContestedPrimary === state.contestedPrimaryHostBySessionKey) {
      nextContestedPrimary = { ...state.contestedPrimaryHostBySessionKey }
    }
    delete nextContestedPrimary[key]
  }
  const contestedPrimaryChanged = nextContestedPrimary !== state.contestedPrimaryHostBySessionKey
  const nextContestedSessions = omitRuntimeHostedRecordEntries(
    state.contestedHostWorkspaceSessions,
    removed
  )
  const contestedSessionsChanged = nextContestedSessions !== state.contestedHostWorkspaceSessions
  const nextHydratedHosts = state.hydratedRuntimeSessionHostIds?.some((hostId) =>
    isRemovedRuntimeHostId(hostId, removed)
  )
    ? state.hydratedRuntimeSessionHostIds.filter(
        (hostId) => !isRemovedRuntimeHostId(hostId, removed)
      )
    : state.hydratedRuntimeSessionHostIds
  const hydratedHostsChanged = nextHydratedHosts !== state.hydratedRuntimeSessionHostIds
  const nextCloseIntents = omitRecordKeys(
    state.clientHostedBrowserCloseIntentsByEnvironment,
    removed
  )
  const closeIntentsChanged =
    nextCloseIntents !== state.clientHostedBrowserCloseIntentsByEnvironment
  const clearActiveHost = isRemovedRuntimeHostId(state.activeWorkspaceExecutionHostId, removed)
  if (
    !contestedPrimaryChanged &&
    !contestedSessionsChanged &&
    !hydratedHostsChanged &&
    !closeIntentsChanged &&
    !clearActiveHost
  ) {
    return null
  }
  return {
    ...(contestedPrimaryChanged ? { contestedPrimaryHostBySessionKey: nextContestedPrimary } : {}),
    ...(contestedSessionsChanged ? { contestedHostWorkspaceSessions: nextContestedSessions } : {}),
    ...(hydratedHostsChanged ? { hydratedRuntimeSessionHostIds: nextHydratedHosts } : {}),
    ...(closeIntentsChanged
      ? { clientHostedBrowserCloseIntentsByEnvironment: nextCloseIntents }
      : {}),
    ...(clearActiveHost ? { activeWorkspaceExecutionHostId: null } : {})
  }
}
