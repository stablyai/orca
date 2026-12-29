import { initializeNewRootProjectGroupOrder } from './project-group-update-persistence'
import type { AppStoreGet, AppStoreSet } from '../types'
import type { Repo } from '../../../../shared/repository/repo-types'
import { selectProjectGroupRemovalTargets } from './project-group-removal-targets'
import { projectMemberLinks } from '#shared/project/catalog/project-member-removal'
import { groupedBy } from '#shared/collections/grouped-by'
import {
  getRepoHostIdentity,
  getRepoHostIdentityForParts,
  type HostScopedRepoKey
} from '#shared/repository/repo-host-identity'
import {
  isProjectGroupJoinableFromCatalog,
  projectGroupMatchesOwnerHost,
  resolveProjectGroupOwnerHostId,
  runtimeTargetForProjectGroupOwner
} from './project-group-owner-routing'
import { findRepoForHost, isSameRepoRow } from '../repos/repo-host-identity'
import { callRuntimeRpc } from '../../runtime/rpc/calls/runtime-rpc-call'
import { ipcOrRuntimeTargetForHostId } from '../../runtime/rpc/targets/runtime-client-target'
import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { ProjectRemovalFailure, RepoSlice } from '../repos/repo-state'
import { mergeProjectCompatibilityForHostRepoChange } from '../repos/repo-catalog-identity'
import { forgetRemovedWorkspaceContent } from '../slices/worktrees/teardown/removed-workspace-kept-content'
import { selectFolderWorkspaces } from '../workspaces/catalog/workspace-record-fields'
import { getLastRootProjectRank } from '#shared/sidebar-list/sections/root-project-order'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { applyProjectGroupDeleteCascade } from './project-group-removal-state'
import { adoptFromEndpoint } from '../host-catalog/endpoint-catalog-adoption'
import { readIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { notifyProjectMoveFailed } from './project-move-failure-toast'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'

function projectRemovalOrder(
  members: readonly Repo[],
  state: Pick<RepoSlice, 'projects' | 'projectHostSetups'>
): Repo[] {
  const links = projectMemberLinks(state.projects, state.projectHostSetups)
  const owners = groupedBy(links, ({ memberRepoId, setup }) =>
    getRepoHostIdentityForParts(memberRepoId, setup.hostId)
  )
  const remaining = new Map(members.map((row) => [getRepoHostIdentity(row), row]))
  const result: Repo[] = []
  const visit = (key: HostScopedRepoKey): void => {
    const row = remaining.get(key)
    if (!row) {
      return
    }
    // Visit once even on a cycle. The host still refuses any unresolved links.
    remaining.delete(key)
    for (const { setup } of owners.get(key) ?? []) {
      visit(getRepoHostIdentityForParts(setup.repoId, setup.hostId))
    }
    result.push(row)
  }
  for (const key of remaining.keys()) {
    visit(key)
  }
  return result
}

function notifyProjectGroupOnOtherHost(): void {
  toast.error(
    translate('auto.store.slices.repos.moveToGroupOtherHost', 'Could not move project to group'),
    {
      description: translate(
        'auto.store.slices.repos.moveToGroupOtherHostDesc',
        'The computer this project runs on does not have this group. A project can only join groups saved on its own computer.'
      )
    }
  )
}

export function createProjectGroupMutationActions(
  set: AppStoreSet,
  get: AppStoreGet
): Pick<
  RepoSlice,
  | 'createProjectGroup'
  | 'updateProjectGroup'
  | 'deleteProjectGroup'
  | 'deleteProjectGroupWithContainedProjects'
  | 'moveProjectToGroup'
> {
  // Places given to moves that are still saving, so a second one lands after the first.
  const savingRootOrders = new Set<number>()
  return {
    createProjectGroup: async (name, hostId) => {
      try {
        // Why: a new group lands on the host of the project that seeds it, not the focused one.
        const target = ipcOrRuntimeTargetForHostId(hostId)
        if (!target) {
          return null
        }
        const group =
          target.kind === 'local'
            ? await window.api.projectGroups.create({
                name,
                createdFrom: 'manual'
              })
            : (
                await callRuntimeRpc(
                  target,
                  'projectGroup.create',
                  { name, createdFrom: 'manual' },
                  { timeoutMs: 15_000 }
                )
              ).group
        const orderedGroup = await initializeNewRootProjectGroupOrder(target, group, get())
        const ownedGroup = adoptFromEndpoint(target, { kind: 'projectGroup', row: orderedGroup })
        const ownerHostId = getRepoExecutionHostId(ownedGroup)
        set((s) => {
          const existing = s.projectGroups.find((entry) =>
            projectGroupMatchesOwnerHost(entry, ownedGroup.id, ownerHostId)
          )
          if (existing && orderedGroup === group) {
            return s
          }
          // Keep newer catalog fields, but include the order confirmed after that refresh.
          const { rootProjectOrder, tabOrder } = ownedGroup
          const nextGroup = existing ? { ...existing, rootProjectOrder, tabOrder } : ownedGroup
          return {
            projectGroups: existing
              ? s.projectGroups.map((entry) => (entry === existing ? nextGroup : entry))
              : [...s.projectGroups, nextGroup],
            folderWorkspacePathStatuses: {}
          }
        })
        return ownedGroup
      } catch (err) {
        console.error('Failed to create project group:', err)
        return null
      }
    },

    updateProjectGroup: (groupId, updates, options) =>
      get().updateProjectGroups([{ groupId, updates, hostId: options?.hostId }]),

    deleteProjectGroup: async (groupId, options) => {
      try {
        const ownerHostId = resolveProjectGroupOwnerHostId(get(), groupId, options?.hostId)
        const target = runtimeTargetForProjectGroupOwner(get(), groupId, options?.hostId)
        if (!target) {
          return false
        }
        const deleted =
          target.kind === 'local'
            ? await window.api.projectGroups.delete({ groupId })
            : (
                await callRuntimeRpc(
                  target,
                  'projectGroup.delete',
                  { groupId },
                  { timeoutMs: 15_000 }
                )
              ).deleted
        if (!deleted) {
          return false
        }
        const before = selectFolderWorkspaces(get())
        set((s) => applyProjectGroupDeleteCascade(s, groupId, ownerHostId))
        if (target.kind === 'environment') {
          const left = new Set(selectFolderWorkspaces(get()))
          forgetRemovedWorkspaceContent(
            target.environmentId,
            before.flatMap((row) => (left.has(row) ? [] : [folderWorkspaceKey(row.id)]))
          )
        }
        return true
      } catch (err) {
        console.error('Failed to delete project group:', err)
        return false
      }
    },

    deleteProjectGroupWithContainedProjects: async (groupId, options) => {
      const ownerHostId = resolveProjectGroupOwnerHostId(get(), groupId, options.hostId)
      const targets = selectProjectGroupRemovalTargets(
        get().projectGroups,
        get().repos,
        groupId,
        ownerHostId
      )
      const requestedProjectIds = options.removeContainedProjects ? targets.projectIds : []
      if (!targets.groupExists) {
        return {
          status: 'missing-group',
          groupId,
          requestedProjectIds,
          removedProjectIds: [],
          failedProjectRemovals: []
        }
      }

      const deleted = await get().deleteProjectGroup(groupId, {
        hostId: ownerHostId ?? undefined
      })
      if (!deleted) {
        return {
          status: 'group-delete-failed',
          groupId,
          requestedProjectIds,
          removedProjectIds: [],
          failedProjectRemovals: []
        }
      }

      if (!options.removeContainedProjects) {
        return {
          status: 'deleted-group',
          groupId,
          requestedProjectIds,
          removedProjectIds: [],
          failedProjectRemovals: []
        }
      }

      const removedProjectIds: string[] = []
      const failedProjectRemovals: ProjectRemovalFailure[] = []
      // Cascade captured members by host; same-ID rows outside this group on other hosts must survive.
      const members = targets.projects.flatMap(
        ({ id, hostId }) => findRepoForHost(get().repos, id, { hostId }) ?? []
      )
      // An unstamped group already routes to the focused host.
      const removable = ownerHostId
        ? members
        : [...groupedBy(members, (row) => row.id)].flatMap(
            ([id, rows]) => findRepoForHost(rows, id, { settings: get().settings }) ?? []
          )
      const removalErrors = new Map<HostScopedRepoKey, unknown>()
      for (const row of projectRemovalOrder(removable, get())) {
        try {
          await get().removeProject(row.id, {
            hostId: getRepoExecutionHostId(row),
            confirmedDiscards: options.confirmedDiscards,
            errorFeedback: (error) => removalErrors.set(getRepoHostIdentity(row), error)
          })
        } catch (err) {
          console.error('Failed to remove contained project:', err)
        }
      }
      const remaining = new Set(get().repos.map(getRepoHostIdentity))
      let requested = targets.projects
      if (!ownerHostId) {
        const selected = new Map(removable.map((row) => [row.id, getRepoExecutionHostId(row)]))
        // Keep ambiguous members in the count when no host could be selected.
        requested = requested.filter(
          ({ id, hostId }) => !selected.has(id) || selected.get(id) === hostId
        )
      }
      for (const { id: projectId, hostId } of requested) {
        const key = getRepoHostIdentityForParts(projectId, hostId)
        if (remaining.has(key)) {
          failedProjectRemovals.push({
            projectId,
            reason: readIpcErrorMessage(removalErrors.get(key))
          })
        } else {
          removedProjectIds.push(projectId)
        }
      }

      return {
        status: 'deleted-group',
        groupId,
        requestedProjectIds: requested.map(({ id }) => id),
        removedProjectIds,
        failedProjectRemovals
      }
    },

    moveProjectToGroup: async (project, groupId, order, options) => {
      const fail = (notify: () => void): false => {
        if (options?.errorFeedback !== 'silent') {
          notify()
        }
        return false
      }
      let appendedOrder: number | undefined
      try {
        const repo = get().repos.find((candidate) => isSameRepoRow(candidate, project))
        const repoHostId = repo ? getRepoExecutionHostId(repo) : null
        const target = repoHostId ? ipcOrRuntimeTargetForHostId(repoHostId) : null
        if (!repo || !repoHostId || !target) {
          return fail(notifyProjectMoveFailed)
        }
        if (groupId && !isProjectGroupJoinableFromCatalog(get().projectGroups, groupId, target)) {
          return fail(notifyProjectGroupOnOtherHost)
        }
        if (groupId === null && order === undefined) {
          // Only the whole list shows what is last; a host knows just its own projects.
          const last = getLastRootProjectRank(get().repos, get().projectGroups)
          appendedOrder = Math.max(last, ...savingRootOrders) + 1
          savingRootOrders.add(appendedOrder)
          order = appendedOrder
        }
        const moved =
          target.kind === 'local'
            ? await window.api.projectGroups.moveProject({
                projectId: repo.id,
                groupId,
                order,
                hostId: repoHostId
              })
            : (
                await callRuntimeRpc(
                  target,
                  'projectGroup.moveProject',
                  // Why connectionId: the server's own twins differ only by their SSH target there.
                  { repo: repo.id, groupId, order, connectionId: repo.connectionId ?? null },
                  { timeoutMs: 15_000 }
                )
              ).repo
        if (!moved) {
          return fail(notifyProjectMoveFailed)
        }
        const ownedMoved = adoptFromEndpoint(target, { kind: 'repo', row: moved })
        const movedHostId = getRepoExecutionHostId(ownedMoved)
        set((s) => {
          const nextRepos = s.repos.map((candidate) =>
            isSameRepoRow(candidate, repo) ? ownedMoved : candidate
          )
          return {
            repos: nextRepos,
            ...mergeProjectCompatibilityForHostRepoChange({
              previous: { projects: s.projects, projectHostSetups: s.projectHostSetups },
              nextRepos,
              hostId: movedHostId
            }),
            folderWorkspacePathStatuses: {}
          }
        })
        // Why: hosts store an unknown group id as "no group" and still return the row (#13699).
        if (groupId && (moved.projectGroupId ?? null) !== groupId) {
          return fail(notifyProjectGroupOnOtherHost)
        }
        return true
      } catch (err) {
        console.error('Failed to move repo to group:', err)
        return fail(() => notifyProjectMoveFailed(readIpcErrorMessage(err)))
      } finally {
        if (appendedOrder !== undefined) {
          savingRootOrders.delete(appendedOrder)
        }
      }
    }
  }
}
