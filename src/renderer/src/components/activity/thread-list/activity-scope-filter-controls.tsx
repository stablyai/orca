import React, { useMemo } from 'react'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { DropdownMenuCheckboxItem, DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import SidebarRepositoryFilterSection from '@/components/sidebar/worktree-list/controls/SidebarRepositoryFilterSection'
import { SidebarHostScopeMenuSection } from '@/components/sidebar/worktree-list/controls/SidebarHostScopeMenuSection'
import {
  getSidebarHostVisibilityLabel,
  shouldShowHostScopeControls
} from '@/components/sidebar/worktree-list/controls/sidebar-host-options'
import { useSidebarHostScopeOptions } from '@/components/sidebar/worktree-list/controls/use-sidebar-host-scope-options'
import { useProjectFilterEntries } from '@/components/sidebar/worktree-list/controls/use-project-filter-entries'
import { useUserManagedRepos } from '@/store/repos/user-managed-repos'
import { appStoreActions } from '@/store/actions'

/** Persisted Agents scope is separate from workspace navigation filters; the parent owns the Filters label/separator. */
export function ActivityScopeFilterMenuItems(): React.JSX.Element {
  const t = useTranslate()
  const agentsVisibleHostIds = useAppStoreKey('agentsVisibleHostIds')
  const setAgentsVisibleHostIds = appStoreActions.setAgentsVisibleHostIds
  const agentsFilterRepoIds = useAppStoreKey('agentsFilterRepoIds')
  const setAgentsFilterRepoIds = appStoreActions.setAgentsFilterRepoIds
  const hideAutomationGenerated = useAppStoreKey('agentsHideAutomationGeneratedWorkspaces')
  const setHideAutomationGenerated = appStoreActions.setAgentsHideAutomationGeneratedWorkspaces
  const hideCliCreated = useAppStoreKey('agentsHideCliCreatedWorkspaces')
  const setHideCliCreated = appStoreActions.setAgentsHideCliCreatedWorkspaces
  const hideFromOtherDevices = useAppStoreKey('agentsHideWorkspacesFromOtherDevices')
  const setHideFromOtherDevices = appStoreActions.setAgentsHideWorkspacesFromOtherDevices
  // Same gate as the workspace menu: other-client provenance only exists with paired runtimes.
  const showOtherClientFilter = useAppStoreFields(
    [
      'runtimeEnvironmentCatalogHydrated',
      'runtimeEnvironments',
      'agentsHideWorkspacesFromOtherDevices'
    ],
    (s) =>
      !s.runtimeEnvironmentCatalogHydrated ||
      s.runtimeEnvironments.length > 0 ||
      s.agentsHideWorkspacesFromOtherDevices
  )
  const { hostOptions } = useSidebarHostScopeOptions()
  const showHostScopeControls = shouldShowHostScopeControls(hostOptions)
  const hasScopeFilter = agentsVisibleHostIds !== null || agentsFilterRepoIds.length > 0

  return (
    <>
      <DropdownMenuCheckboxItem
        checked={hideAutomationGenerated}
        onCheckedChange={(checked) => setHideAutomationGenerated(checked === true)}
        onSelect={(event) => event.preventDefault()}
      >
        {t(
          'auto.components.activity.ActivityScopeFilterControls.hideAutomationCreated',
          'Hide automation-created'
        )}
      </DropdownMenuCheckboxItem>
      <DropdownMenuCheckboxItem
        checked={hideCliCreated}
        onCheckedChange={(checked) => setHideCliCreated(checked === true)}
        onSelect={(event) => event.preventDefault()}
      >
        {t(
          'auto.components.activity.ActivityScopeFilterControls.hideCliCreated',
          'Hide CLI-created'
        )}
      </DropdownMenuCheckboxItem>
      {showOtherClientFilter ? (
        <DropdownMenuCheckboxItem
          checked={hideFromOtherDevices}
          onCheckedChange={(checked) => setHideFromOtherDevices(checked === true)}
          onSelect={(event) => event.preventDefault()}
          aria-label={t(
            'auto.components.activity.ActivityScopeFilterControls.hideOtherClientsAria',
            'Hide agents in workspaces created from other Orca clients on shared remote servers'
          )}
        >
          {t(
            'auto.components.activity.ActivityScopeFilterControls.hideOtherClients',
            'Hide other-client agents'
          )}
        </DropdownMenuCheckboxItem>
      ) : null}
      {showHostScopeControls ? (
        <SidebarHostScopeMenuSection
          hostVisibilityLabel={getSidebarHostVisibilityLabel(agentsVisibleHostIds, hostOptions, t)}
          hostOptions={hostOptions}
          preserveWorkspaceBoardOpen={false}
          // Why: the section only calls this to reset to "all hosts".
          setWorkspaceHostScope={() => setAgentsVisibleHostIds(null)}
          visibleWorkspaceHostIds={agentsVisibleHostIds}
          setVisibleWorkspaceHostIds={setAgentsVisibleHostIds}
        />
      ) : null}
      <SidebarRepositoryFilterSection
        filterRepoIds={agentsFilterRepoIds}
        setFilterRepoIds={setAgentsFilterRepoIds}
        // Hidden projects' agents still list here, so their projects stay filterable.
        includeHidden
      />
      {hasScopeFilter ? (
        <DropdownMenuItem
          onSelect={() => {
            setAgentsVisibleHostIds(null)
            setAgentsFilterRepoIds([])
          }}
        >
          {t(
            'auto.components.activity.ActivityScopeFilterControls.resetScope',
            'Show all hosts and projects'
          )}
        </DropdownMenuItem>
      ) : null}
    </>
  )
}

/** Count persisted filters, including stale repo IDs, so hidden agents stay discoverable and resettable. */
export function useActivityScopeFilterCount(): number {
  const projects = useProjectFilterEntries(useUserManagedRepos())
  const filterRepoIds = useAppStoreKey('agentsFilterRepoIds')
  const projectFilterCount = useMemo(() => {
    const projectKeyByRepoId = new Map(
      projects.flatMap(({ key, repoIds }) => repoIds.map((id) => [id, key] as const))
    )
    return new Set(filterRepoIds.map((id) => projectKeyByRepoId.get(id) ?? id)).size
  }, [projects, filterRepoIds])
  const otherFilterCount = useAppStoreFields(
    [
      'agentsVisibleHostIds',
      'agentsHideWorkspacesFromOtherDevices',
      'agentsHideAutomationGeneratedWorkspaces',
      'agentsHideCliCreatedWorkspaces'
    ],
    (state) =>
      (state.agentsVisibleHostIds !== null ? 1 : 0) +
      (state.agentsHideWorkspacesFromOtherDevices ? 1 : 0) +
      (state.agentsHideAutomationGeneratedWorkspaces ? 1 : 0) +
      (state.agentsHideCliCreatedWorkspaces ? 1 : 0)
  )
  return projectFilterCount + otherFilterCount
}
