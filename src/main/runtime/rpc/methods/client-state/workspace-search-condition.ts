import { isDeepStrictEqual } from 'node:util'
import { applyInheritedProjectGroups } from '#shared/project/groups/project-group-inheritance'
import {
  folderWorkspaceRepoId,
  getFolderWorkspaceHostIdentity,
  projectGroupIdFromRepoId
} from '#shared/folder-workspaces/folder-workspace-worktree'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import {
  workspaceSearchProject,
  workspaceSearchRowFlags
} from '#shared/workspace-view/workspace-view-ui-fields'
import {
  composeWorktreeHostIdentity,
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity
} from '#shared/worktree/host-qualified-identity'
import type { WorkspaceSearchServer } from '../../../mobile-desktop-relay/mobile-relay-host-catalog'
import { pendingWorktreeRemovals } from '../../../../workspaces/removal/worktree-removal-table'
import { isRepoHiddenFromProjects } from '#shared/project/catalog/hidden-projects'
import {
  getRepoHostIdentity,
  getRepoHostIdentityForParts
} from '#shared/repository/repo-host-identity'
import type { Repo } from '#shared/repository/repo-types'
import { readMobileProjectSectionsWithWindow } from '../../../sidebar-inputs/catalog/mobile-project-sections-snapshot'
import type { WorkspaceSearchSnapshot } from '#shared/rpc-contract/client-ui/client-ui-params'
import { buildPairedServerActivityFacts } from '#shared/sidebar-list/feed-facts/paired-server-activity-facts'
import { isIdleWorkspaceActivity } from '#shared/sidebar-list/feed-facts/workspace-activity-facts'
import type { RpcContext } from '../../core'

type SearchRepo = Pick<
  Repo,
  'id' | 'connectionId' | 'executionHostId' | 'hiddenAt' | 'displayName' | 'projectGroupId'
>

function publishedServerCatalog(
  { runtime }: RpcContext,
  servers: readonly WorkspaceSearchServer[],
  own: Repo[]
) {
  if (!runtime.parts.sidebar.pairedServerRows) {
    const snapshot = readMobileProjectSectionsWithWindow()
    if (snapshot.catalog && runtime.isAuthoritativeWindowLive?.(snapshot.windowId) === true) {
      return snapshot.catalog
    }
  }
  // Mirror the sidebar's fold. An ungrouped copy on a server can inherit a
  // group from the local project or from a previously adopted server.
  let repos = own
  for (const { catalog } of servers) {
    if (catalog) {
      repos = repos.concat(applyInheritedProjectGroups(repos, catalog.repos))
    }
  }
  return {
    repos,
    unconfirmedGroupHosts: undefined,
    unconfirmedMembershipHosts: undefined,
    projectGroups: servers.flatMap(({ catalog }) => catalog?.projectGroups ?? [])
  }
}

function projectsStillVisible(
  context: RpcContext,
  { projects }: WorkspaceSearchSnapshot,
  servers: readonly WorkspaceSearchServer[]
): boolean {
  if (!projects.length) {
    return true
  }
  const { runtime } = context
  const own = runtime
    .listVisibleRepos()
    .filter((repo) => !repo.executionHostId?.startsWith('runtime:'))
  const published = projects.some((project) => project.hostId.startsWith('runtime:'))
    ? publishedServerCatalog(context, servers, own)
    : null
  const visible = new Map<string, SearchRepo>()
  for (const repo of own) {
    if (!isRepoHiddenFromProjects(repo)) {
      visible.set(getRepoHostIdentity(repo), repo)
    }
  }
  for (const repo of published?.repos ?? []) {
    if (repo.executionHostId?.startsWith('runtime:') && !isRepoHiddenFromProjects(repo)) {
      visible.set(getRepoHostIdentity(repo), repo)
    }
  }
  return projects.every(({ repoId, hostId, displayName, groups, direct }) => {
    const groupById = (id: string) =>
      runtime.requireStore().getProjectGroup(id) ??
      (hostId.startsWith('runtime:')
        ? published?.projectGroups?.find((group) => group.id === id)
        : undefined)
    const groupId = projectGroupIdFromRepoId(repoId)
    const folder = groupId && groupById(groupId)
    const repo = folder
      ? { displayName: folder.name, projectGroupId: folder.id }
      : visible.get(getRepoHostIdentityForParts(repoId, hostId))
    if (!repo) {
      return false
    }
    // A worktree may still be listed after the repo was hidden. Only the
    // repo catalog confirms project visibility, even for a direct name hit.
    if (!groupId && published?.unconfirmedMembershipHosts?.includes(hostId)) {
      return false
    }
    if (direct) {
      return repo.displayName === displayName
    }
    for (const { id } of groups) {
      const source = groupById(id)?.executionHostId
      if (
        source?.startsWith('runtime:') &&
        (published?.unconfirmedGroupHosts?.includes(source) ||
          servers.some(
            (server) =>
              server.hostId === source && (!server.rows || server.catalog?.groupsUnconfirmed)
          ))
      ) {
        return false
      }
    }
    const current = workspaceSearchProject(repo, groupById)
    return current.displayName === displayName && isDeepStrictEqual(current.groups, groups)
  })
}

function activityReader({ runtime }: RpcContext, { worktrees }: WorkspaceSearchSnapshot) {
  const { sidebarFacts, pairedServerRows } = runtime.parts.sidebar
  if (!sidebarFacts || !worktrees.some((row) => row.active !== undefined)) {
    return (key: string) => runtime.parts.overview.workspaceSearchActivity(key)
  }
  const local = sidebarFacts.getWorkspaceActivityFacts().facts
  const retained = new Set<string>(sidebarFacts.getSidebarTemporalSnapshot().retention?.retainedIds)
  const paired =
    pairedServerRows &&
    worktrees.some((row) => row.active !== undefined && row.key.startsWith('runtime:'))
      ? buildPairedServerActivityFacts(pairedServerRows.workspaceSearchFeedRows(), (host) =>
          runtime.requireStore().getWorkspaceSession(host)
        )
      : null
  return (key: string) => {
    const host = getExecutionHostIdFromWorktreeHostIdentity(key)
    const id = getWorktreeIdFromHostIdentity(key)
    if (!host || !id) {
      return undefined
    }
    const facts = host.startsWith('runtime:')
      ? paired?.[composeWorktreeHostIdentity(host, id)]
      : local[id]
    return retained.has(key) || (!!facts && !isIdleWorkspaceActivity(facts))
  }
}

export function workspaceMatchesStillPresent(
  context: RpcContext,
  snapshot: WorkspaceSearchSnapshot,
  servers: readonly WorkspaceSearchServer[]
): boolean {
  // Feed headings also depend on other rows (e.g. the last other host),
  // PR state and custom status labels. Check the version that supplied them.
  if (
    snapshot.headingAt &&
    !context.runtime.parts.sidebar.sidebarInputsFeed?.isCurrent(snapshot.headingAt)
  ) {
    return false
  }
  if (!projectsStillVisible(context, snapshot, servers)) {
    return false
  }
  const { runtime } = context
  const { worktrees, projects, filters } = snapshot
  const activity = activityReader(context, snapshot)
  const { workspaceRows } = runtime.parts.sidebar
  const rows = workspaceRows?.confirmedRows()
  // The Git cache includes rows excluded by worktree.ps, e.g. after an
  // external-worktree visibility change. Re-evaluate that filter once per write.
  const { catalog } = runtime.parts
  const snapshotRows = !workspaceRows && catalog.resolvedWorktrees.peek()
  const visibleRows = snapshotRows
    ? new Set(catalog.visibleResolvedWorktreeSnapshot(snapshotRows).worktrees)
    : null
  const remote = new Map<string, NonNullable<WorkspaceSearchServer['rows']>[number]>()
  // An empty project heading stops being a match as soon as a row replaces it.
  // A missing or refreshing list cannot establish emptiness.
  const headings = projects.filter((project) => project.empty)
  if (headings.length) {
    const emptyHosts = new Set(headings.map((project) => project.hostId))
    const empty = new Set(
      headings.map((project) => getRepoHostIdentityForParts(project.repoId, project.hostId))
    )
    for (const hostId of emptyHosts) {
      if (
        hostId.startsWith('runtime:') &&
        !servers.some((server) => server.hostId === hostId && server.rows)
      ) {
        return false
      }
    }
    if ([...emptyHosts].some((host) => !host.startsWith('runtime:'))) {
      const current = workspaceRows ? rows && Object.values(rows) : visibleRows && [...visibleRows]
      if (
        !current ||
        current.some(
          (row) =>
            !row.removing &&
            !row.isArchived &&
            empty.has(
              getRepoHostIdentityForParts(
                row.repoId,
                ('identity' in row && row.identity?.executionHostId) || row.hostId || 'local'
              )
            )
        )
      ) {
        return false
      }
    }
    for (const server of servers) {
      if (
        emptyHosts.has(server.hostId) &&
        server.rows?.some(
          (row) =>
            !row.removing &&
            !row.isArchived &&
            (typeof row.repoId !== 'string' ||
              empty.has(getRepoHostIdentityForParts(row.repoId, server.hostId)))
        )
      ) {
        return false
      }
    }
  }
  for (const server of servers) {
    for (const row of server.rows ?? []) {
      if (!row.removing && row.isArchived !== true && typeof row.worktreeId === 'string') {
        remote.set(composeWorktreeHostIdentity(server.hostId, row.worktreeId), row)
      }
    }
  }
  return worktrees.every(
    ({ key, repoId, branch, displayName, instanceId, relay, active, pinned }) => {
      if (active !== undefined && activity(key) !== active) {
        return false
      }
      const same = (row: Readonly<Record<string, unknown>>) =>
        row.repoId === repoId &&
        row.branch === branch &&
        row.displayName === displayName &&
        (pinned === undefined || pinned === (row.isPinned === true))
      const host = getExecutionHostIdFromWorktreeHostIdentity(key)
      const id = getWorktreeIdFromHostIdentity(key)
      if (!host || !id || composeWorktreeHostIdentity(host, id) !== key) {
        return false
      }
      if (host.startsWith('runtime:')) {
        const row = remote.get(key)
        return (
          !!row &&
          same(row) &&
          row.worktreeInstanceId === instanceId &&
          (!relay ||
            ((row.repo === undefined || row.repo === relay.repo) &&
              isDeepStrictEqual(workspaceSearchRowFlags(row, filters), relay.flags)))
        )
      }
      if (host === 'local' && pendingWorktreeRemovals.has(id)) {
        return false
      }
      // A feed can still hold a folder row after its group disappears. worktree.ps
      // lists folders separately from the per-repository Git scans.
      const scope = parseWorkspaceKey(id)
      if (scope?.type === 'folder') {
        const folder = runtime.getVisibleFolderWorkspace(scope.folderWorkspaceId)
        if (
          !folder ||
          folder.isArchived ||
          getFolderWorkspaceHostIdentity(folder) !== key ||
          folderWorkspaceRepoId(folder.projectGroupId) !== repoId ||
          !runtime.requireStore().getProjectGroup(folder.projectGroupId)
        ) {
          return false
        }
        if (!workspaceRows) {
          return folder.name === displayName
        }
      }
      if (workspaceRows) {
        // A legacy local row can have an unqualified key. Its published owner still has to match.
        const row =
          rows?.[key] ??
          (host === 'local' ? rows?.[composeWorktreeHostIdentity(undefined, id)] : undefined)
        return (
          row?.hostId === host &&
          !row.removing &&
          !row.isArchived &&
          same(row) &&
          row.instanceId === instanceId
        )
      }
      const row = catalog.resolvedWorktrees.lookup(host, id)
      return (
        !!row &&
        !!visibleRows?.has(row) &&
        !row.removing &&
        !row.isArchived &&
        same(row) &&
        row.instanceId === instanceId
      )
    }
  )
}
