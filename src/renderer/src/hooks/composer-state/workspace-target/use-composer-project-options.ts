import { useCallback, useMemo, useState } from 'react'
import { useAppStateView } from '@/store/retained-views/app-state-view'
import { useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import { startPageSidebarOrder } from '@/lib/workspace/creation/start-page-sidebar-order'
import { startPageProjectOrder } from '@/lib/workspace/creation/start-page-project-order'
import {
  getRepoHostIdentity,
  getRepoHostIdentityForParts
} from '#shared/repository/repo-host-identity'
import {
  buildNewWorkspaceCreateTargetOptions,
  getProjectRowHostSetups,
  type BuildNewWorkspaceCreateTargetOptionsInput,
  type NewWorkspaceProjectOption
} from '@/lib/workspace/creation/new-workspace-project-options'
import {
  buildProjectHostSetupOptions,
  type ProjectHostSetupOption
} from '@/lib/workspace/creation/project-host-setup-options'
import { pickerRepos } from '../../../../../shared/project/catalog/hidden-projects'
import {
  getProjectGroupingSettings,
  type ProjectGroupingClientSettings
} from '../../../../../shared/project/grouping/project-grouping-settings'

/** The composer's project picker, grouped with the viewer's own project grouping settings. */
export function useComposerProjectOptions(
  input: Omit<BuildNewWorkspaceCreateTargetOptionsInput, 'groupingSettings'> & {
    settings: ProjectGroupingClientSettings | null | undefined
  }
) {
  const { projects, projectHostSetups, eligibleRepos, projectGroups, hosts } = input
  const groupingSettings = getProjectGroupingSettings(input.settings)
  return useMemo(() => {
    const build = (repos: typeof eligibleRepos): NewWorkspaceProjectOption[] =>
      buildNewWorkspaceCreateTargetOptions({
        projects,
        projectHostSetups,
        eligibleRepos: repos,
        projectGroups,
        hosts,
        groupingSettings
      })
    const listedRepos = pickerRepos(eligibleRepos)
    const listed = build(listedRepos)
    // Only an explicit selection can bring a hidden project back into its picker.
    const forSelection = (id: string | undefined): NewWorkspaceProjectOption[] => {
      const repos =
        id && listedRepos !== eligibleRepos ? pickerRepos(eligibleRepos, id) : listedRepos
      return repos.length === listedRepos.length ? listed : build(repos)
    }
    // Hiding one copy must not let its setup win through a visible copy with the same repo id.
    const owners = new Set(listedRepos.map(getRepoHostIdentity))
    const listedSetups = projectHostSetups.filter((setup) =>
      owners.has(getRepoHostIdentityForParts(setup.repoId, setup.hostId))
    )
    const projectRows = {
      eligibleRepos: listedRepos,
      projectHostSetups: getProjectRowHostSetups(listed, listedSetups)
    }
    const sidebarOrder = () =>
      startPageSidebarOrder(listed, eligibleRepos, {
        projectGroups,
        projectHostSetups: projectRows.projectHostSetups
      })
    return { projectRows, listed, forSelection, sidebarOrder }
  }, [eligibleRepos, groupingSettings, hosts, projectGroups, projectHostSetups, projects])
}

const FOLLOW_SIDEBAR_KEY = 'orca.startPage.followSidebarProjectOrder'

function readFollowSidebar() {
  try {
    return localStorage.getItem(FOLLOW_SIDEBAR_KEY) === 'true'
  } catch {
    return false
  }
}

/** Finish ranking once startup history arrives. Later workspace visits wait for the next opening. */
export function useStartPageProjects(
  enabled: boolean,
  { listed, sidebarOrder }: ReturnType<typeof useComposerProjectOptions>,
  seedRepoId: string | null
) {
  const view = useAppStateView()
  const [opening] = useState(() => {
    if (!enabled) {
      return null
    }
    const state = view.getState()
    return {
      order: startPageProjectOrder(state, listed, seedRepoId),
      refresh: state.startupWorktreeRefreshCompleted
        ? null
        : () => startPageProjectOrder(view.getState(), listed, seedRepoId)
    }
  })
  const ready = useAppStoreKeyWhen(
    Boolean(opening?.refresh),
    'startupWorktreeRefreshCompleted',
    Boolean,
    false
  )
  const order = useMemo(
    () => (ready && opening?.refresh ? opening.refresh() : opening?.order),
    [opening, ready]
  )
  const [followSidebar, setFollowSidebar] = useState(() => enabled && readFollowSidebar())
  const changeOrder = useCallback((checked: boolean) => {
    setFollowSidebar(checked)
    try {
      localStorage.setItem(FOLLOW_SIDEBAR_KEY, String(checked))
    } catch {
      // Keep the choice for this launcher when storage is unavailable.
    }
  }, [])
  const manual = useAppStoreKeyWhen(enabled, 'projectOrderBy', (value) => value === 'manual', false)
  return useMemo(() => {
    if (!order) {
      return undefined
    }
    if (!manual) {
      return order(listed)
    }
    const projects = followSidebar ? { ranked: sidebarOrder(), recentIds: [] } : order(listed)
    return { ...projects, followSidebar, onFollowSidebarChange: changeOrder }
  }, [order, listed, manual, sidebarOrder, followSidebar, changeOrder])
}

/** The composer's Run on rows, keeping one row per combined checkout on a host. */
export function useComposerProjectHostSetupOptions(
  input: Omit<Parameters<typeof buildProjectHostSetupOptions>[0], 'groupingSettings'> & {
    settings: ProjectGroupingClientSettings | null | undefined
  }
): ProjectHostSetupOption[] {
  const { projectId, projectHostSetups, eligibleRepos, hosts, selectedSetup } = input
  const groupingSettings = getProjectGroupingSettings(input.settings)
  return useMemo(
    () =>
      buildProjectHostSetupOptions({
        projectId,
        projectHostSetups,
        eligibleRepos,
        hosts,
        selectedSetup,
        groupingSettings
      }),
    [eligibleRepos, groupingSettings, hosts, projectHostSetups, projectId, selectedSetup]
  )
}
