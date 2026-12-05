import type { AppState } from '../../../types'
import { omitRuntimeHostedRecordEntries } from '../../../host-catalog/removed-runtime-host-rows'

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
