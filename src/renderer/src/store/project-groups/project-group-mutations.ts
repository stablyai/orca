import { initializeNewRootProjectGroupOrder } from './project-group-update-persistence'
import type { AppStoreGet, AppStoreSet } from '../types'
import type { Repo } from '../../../../shared/repository/repo-types'
import { selectProjectGroupRemovalTargets } from './project-group-removal-targets'
import {
  projectGroupMatchesOwnerHost,
  resolveProjectGroupOwnerHostId
} from './project-group-owner-routing'
import {
  findRepoForHost,
  isSameRepoRow,
  repoMatchesHostIdentity
} from '../repos/repo-host-identity'
import { callRuntimeRpc } from '../../runtime/rpc/calls/runtime-rpc-call'
import { ipcOrRuntimeTargetForHostId } from '../../runtime/rpc/targets/runtime-client-target'
import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import type {
  DeleteProjectGroupWithContainedProjectsOptions,
  DeleteProjectGroupWithContainedProjectsResult,
  ProjectRemovalFailure,
  RepoSlice
} from '@/store/repos/repo-state'
import { mergeProjectCompatibilityForHostRepoChange } from '../repos/repo-catalog-identity'
import { getLastRootProjectRank } from '#shared/sidebar-list/sections/root-project-order'
import {
  ensureProjectGroupOnHost,
  getProjectGroupDeleteHostIds,
  mergeProjectGroupDeleteResults
} from './project-group-host-copies'
import { deleteProjectGroupOnHost } from './project-group-host-delete'
import { adoptFromEndpoint } from '../host-catalog/endpoint-catalog-adoption'
import { readIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { notifyProjectMoveFailed } from './project-move-failure-toast'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'

function notifyProjectGroupOnOtherHost(): void {
  toast.error(
    translate('auto.store.slices.repos.moveToGroupOtherHost', 'Could not move project to group'),
    {
      description: translate(
        'projectGroups.moveToGroup.hostCouldNotSaveGroupCopy',
        'The computer this project runs on could not save this group. Update Orca on that computer and try again.'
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
  const deleteProjectGroupWithContainedProjectsOnHost = async (
    groupId: string,
    options: DeleteProjectGroupWithContainedProjectsOptions
  ): Promise<DeleteProjectGroupWithContainedProjectsResult> => {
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

    const deleted = await deleteProjectGroupOnHost(set, get, groupId, ownerHostId ?? undefined)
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
    const membersById = new Map<string, Repo[]>()
    for (const member of targets.projects) {
      const row = findRepoForHost(get().repos, member.id, { hostId: member.hostId })
      if (row) {
        membersById.set(member.id, [...(membersById.get(member.id) ?? []), row])
      }
    }
    for (const projectId of new Set(targets.projectIds)) {
      const members = membersById.get(projectId) ?? []
      // Why: an unstamped group already routes to the focused host, so only that host's member is removed.
      const focusedMember = ownerHostId
        ? null
        : findRepoForHost(members, projectId, { settings: get().settings })
      const removable = ownerHostId ? members : focusedMember ? [focusedMember] : []
      const removableHostIds = removable.map((row) => getRepoExecutionHostId(row))
      for (const hostId of removableHostIds) {
        try {
          await get().removeProject(projectId, {
            hostId,
            confirmedDiscards: options.confirmedDiscards
          })
        } catch (err) {
          console.error('Failed to remove contained project:', err)
        }
      }
      // Why: an ambiguous unstamped member with no focused-host row was left in place, so it counts as remaining.
      const stillExists =
        (members.length > 0 && removableHostIds.length === 0) ||
        removableHostIds.some((hostId) =>
          get().repos.some((repo) => repoMatchesHostIdentity(repo, projectId, hostId))
        )
      if (stillExists) {
        failedProjectRemovals.push({
          projectId,
          reason: 'Project remained in Orca after removeProject completed.'
        })
      } else {
        removedProjectIds.push(projectId)
      }
    }

    return {
      status: 'deleted-group',
      groupId,
      requestedProjectIds,
      removedProjectIds,
      failedProjectRemovals
    }
  }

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
      const hostIds = getProjectGroupDeleteHostIds(get().projectGroups, groupId, options?.hostId)
      const deleted = await Promise.all(
        hostIds.map((hostId) => deleteProjectGroupOnHost(set, get, groupId, hostId))
      )
      return deleted.every(Boolean)
    },

    deleteProjectGroupWithContainedProjects: async (groupId, options) => {
      const results: DeleteProjectGroupWithContainedProjectsResult[] = []
      // Sequential: a failure stops here, and a retry finds only the copies still left.
      for (const hostId of getProjectGroupDeleteHostIds(
        get().projectGroups,
        groupId,
        options.hostId
      )) {
        const result = await deleteProjectGroupWithContainedProjectsOnHost(groupId, {
          ...options,
          hostId
        })
        if (result.status === 'group-delete-failed') {
          return result
        }
        results.push(result)
      }
      return mergeProjectGroupDeleteResults(groupId, results)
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
        // A group saved on another host gets a same-id copy here, so the sidebar keeps one group.
        if (groupId && !(await ensureProjectGroupOnHost(set, get, groupId, target))) {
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
