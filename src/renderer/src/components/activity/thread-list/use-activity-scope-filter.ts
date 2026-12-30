import { useMemo } from 'react'
import type { AppState } from '@/store/types'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { Repo } from '#shared/repository/repo-types'
import {
  EMPTY_PAIRED_DEVICE_IDS_BY_ENVIRONMENT,
  getPairedDeviceIdsByEnvironment
} from '#shared/workspace-view/workspace-creator-visibility'
import { resolveActivityScopeRepoIds, type ActivityScopeFilter } from './activity-scope-filter'

const selectPairedHostStatusesIfFiltered = (s: AppState, statuses: RuntimeStatuses) =>
  s.agentsHideWorkspacesFromOtherDevices ? statuses : null

/** The persisted Agents scope, as the Agents list and the Activity inbox both apply it. */
export function useActivityScopeFilter(
  repoMap: ReadonlyMap<string, Repo>,
  defaultHostId: ExecutionHostId
): ActivityScopeFilter {
  const visibleHostIds = useAppStoreKey('agentsVisibleHostIds')
  const savedRepoIds = useAppStoreKey('agentsFilterRepoIds')
  const hideWorkspacesFromOtherDevices = useAppStoreKey('agentsHideWorkspacesFromOtherDevices')
  const hideAutomationGeneratedWorkspaces = useAppStoreKey(
    'agentsHideAutomationGeneratedWorkspaces'
  )
  const hideCliCreatedWorkspaces = useAppStoreKey('agentsHideCliCreatedWorkspaces')
  const runtimeEnvironments = useAppStoreFields(
    ['agentsHideWorkspacesFromOtherDevices', 'runtimeEnvironments'],
    (s) => (s.agentsHideWorkspacesFromOtherDevices ? s.runtimeEnvironments : null)
  )
  const pairedHostStatuses = useAppStoreWithHostStatuses(selectPairedHostStatusesIfFiltered)
  const pairedDeviceIdsByEnvironment = useMemo(
    () =>
      runtimeEnvironments && pairedHostStatuses
        ? getPairedDeviceIdsByEnvironment(runtimeEnvironments, pairedHostStatuses)
        : EMPTY_PAIRED_DEVICE_IDS_BY_ENVIRONMENT,
    [runtimeEnvironments, pairedHostStatuses]
  )
  return useMemo(
    () => ({
      visibleHostIds,
      filterRepoIds: resolveActivityScopeRepoIds(savedRepoIds, repoMap),
      defaultHostId,
      hideWorkspacesFromOtherDevices,
      pairedDeviceIdsByEnvironment,
      hideAutomationGeneratedWorkspaces,
      hideCliCreatedWorkspaces
    }),
    [
      visibleHostIds,
      savedRepoIds,
      repoMap,
      defaultHostId,
      hideWorkspacesFromOtherDevices,
      pairedDeviceIdsByEnvironment,
      hideAutomationGeneratedWorkspaces,
      hideCliCreatedWorkspaces
    ]
  )
}
