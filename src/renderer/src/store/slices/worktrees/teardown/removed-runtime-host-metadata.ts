import type { AppState } from '../../../types'
import {
  isRemovedRuntimeEnvironmentId,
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
  | 'contestedPrimaryHostBySessionKey'
  | 'contestedHostWorkspaceSessions'
  | 'hydratedRuntimeSessionHostIds'
  | 'clientHostedBrowserCloseIntentsByEnvironment'
  | 'activeWorkspaceExecutionHostId'
>

/** Drops removed runtime host entries from host-keyed catalog, visibility and session metadata; returns null when unchanged. */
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
  let contestedPrimaryHostBySessionKey = state.contestedPrimaryHostBySessionKey
  for (const [key, hostId] of Object.entries(state.contestedPrimaryHostBySessionKey ?? {})) {
    if (!isRemovedRuntimeHostId(hostId, removedEnvironmentIds)) {
      continue
    }
    if (contestedPrimaryHostBySessionKey === state.contestedPrimaryHostBySessionKey) {
      contestedPrimaryHostBySessionKey = { ...state.contestedPrimaryHostBySessionKey }
    }
    delete contestedPrimaryHostBySessionKey[key]
  }
  const contestedHostWorkspaceSessions = omitRuntimeHostedRecordEntries(
    state.contestedHostWorkspaceSessions,
    removedEnvironmentIds
  )
  const hydratedRuntimeSessionHostIds = state.hydratedRuntimeSessionHostIds?.some((hostId) =>
    isRemovedRuntimeHostId(hostId, removedEnvironmentIds)
  )
    ? state.hydratedRuntimeSessionHostIds.filter(
        (hostId) => !isRemovedRuntimeHostId(hostId, removedEnvironmentIds)
      )
    : state.hydratedRuntimeSessionHostIds
  // Keyed by environment id: a removed machine's relayed WSL hosts go with it.
  const clientHostedBrowserCloseIntentsByEnvironment = omitRecordKeys(
    state.clientHostedBrowserCloseIntentsByEnvironment,
    Object.keys(state.clientHostedBrowserCloseIntentsByEnvironment ?? {}).filter((environmentId) =>
      isRemovedRuntimeEnvironmentId(environmentId, removedEnvironmentIds)
    )
  )
  const patch: Partial<RuntimeHostMetadataState> = {
    ...(repoCatalogByHost !== state.repoCatalogByHost ? { repoCatalogByHost } : {}),
    ...(folderWorkspaceCatalogByHost !== state.folderWorkspaceCatalogByHost
      ? { folderWorkspaceCatalogByHost }
      : {}),
    ...(worktreeVisibilityDefaultsByHost !== state.worktreeVisibilityDefaultsByHost
      ? { worktreeVisibilityDefaultsByHost }
      : {}),
    ...(isRemovedRuntimeEnvironmentId(
      state.worktreeVisibilityDefaultsSupportedRuntimeEnvironmentId ?? '',
      removedEnvironmentIds
    )
      ? { worktreeVisibilityDefaultsSupportedRuntimeEnvironmentId: null }
      : {}),
    ...(isRemovedRuntimeEnvironmentId(
      state.worktreeVisibilitySourceDefaultsSupportedRuntimeEnvironmentId ?? '',
      removedEnvironmentIds
    )
      ? { worktreeVisibilitySourceDefaultsSupportedRuntimeEnvironmentId: null }
      : {}),
    ...(contestedPrimaryHostBySessionKey !== state.contestedPrimaryHostBySessionKey
      ? { contestedPrimaryHostBySessionKey }
      : {}),
    ...(contestedHostWorkspaceSessions !== state.contestedHostWorkspaceSessions
      ? { contestedHostWorkspaceSessions }
      : {}),
    ...(hydratedRuntimeSessionHostIds !== state.hydratedRuntimeSessionHostIds
      ? { hydratedRuntimeSessionHostIds }
      : {}),
    ...(clientHostedBrowserCloseIntentsByEnvironment !==
    state.clientHostedBrowserCloseIntentsByEnvironment
      ? { clientHostedBrowserCloseIntentsByEnvironment }
      : {}),
    ...(isRemovedRuntimeHostId(state.activeWorkspaceExecutionHostId, removedEnvironmentIds)
      ? { activeWorkspaceExecutionHostId: null }
      : {})
  }
  return Object.keys(patch).length > 0 ? patch : null
}
