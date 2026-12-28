import {
  matchesMembership,
  sidebarRepos
} from '#shared/project/groups/project-group-membership-overrides'
import {
  createMembershipWriter,
  replaceMembership,
  withoutDeletedGroups
} from './sidebar-membership'
import { initializeNewRootProjectGroupOrder } from './project-group-update-persistence'
import type { AppStoreGet, AppStoreSet } from '../types'
import type { Repo } from '../../../../shared/repository/repo-types'
import {
  confirmedRemovalMatches,
  selectProjectGroupRemovalTargets
} from './project-group-removal-targets'
import {
  projectGroupMatchesOwnerHost,
  resolveProjectGroupOwnerHostId,
  runtimeTargetForProjectGroupOwner
} from './project-group-owner-routing'
import {
  findRepoForHost,
  repoMatchesHostIdentity,
  getRepoRowIdentity
} from '../repos/repo-host-identity'
import { callRuntimeRpc } from '../../runtime/rpc/calls/runtime-rpc-call'
import { ipcOrRuntimeTargetForHostId } from '../../runtime/rpc/targets/runtime-client-target'
import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { ProjectRemovalFailure, RepoSlice } from '../repos/repo-state'
import { createProjectMove } from './project-move'
import { forgetRemovedWorkspaceContent } from '../slices/worktrees/teardown/removed-workspace-kept-content'
import { selectFolderWorkspaces } from '../workspaces/catalog/workspace-record-fields'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { applyProjectGroupDeleteCascade } from './project-group-removal-state'
import { adoptFromEndpoint } from '../host-catalog/endpoint-catalog-adoption'

export function createProjectGroupMutationActions(
  set: AppStoreSet,
  get: AppStoreGet
): Pick<
  RepoSlice,
  | 'createProjectGroup'
  | 'updateProjectGroup'
  | 'deleteProjectGroup'
  | 'deleteProjectGroupWithContainedProjects'
  | 'changeSidebarPlacementOrder'
  | 'moveProjectToGroup'
> {
  const writeMemberships = createMembershipWriter(set, get)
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
        const before = get()
        const cascade = applyProjectGroupDeleteCascade(before, groupId, ownerHostId)
        const kept = new Set(cascade.projectGroups)
        set(cascade)
        if (target.kind === 'environment') {
          const left = new Set(selectFolderWorkspaces(get()))
          forgetRemovedWorkspaceContent(
            target.environmentId,
            selectFolderWorkspaces(before).flatMap((row) =>
              left.has(row) ? [] : [folderWorkspaceKey(row.id)]
            )
          )
        }
        await writeMemberships(
          withoutDeletedGroups(before.projectGroups.filter((group) => !kept.has(group)))
        ).catch(console.error)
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
        sidebarRepos(get()),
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

      const confirmed =
        !options.removeContainedProjects ||
        confirmedRemovalMatches(targets, options.confirmedProjectRows)
      const deleted =
        confirmed && (await get().deleteProjectGroup(groupId, { hostId: ownerHostId ?? undefined }))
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
        const rows = get().repos.filter((row) =>
          repoMatchesHostIdentity(row, member.id, member.hostId)
        )
        const row = rows[0]
        if (rows.length && (rows.length !== 1 || getRepoRowIdentity(row) !== member.rowKey)) {
          if (!failedProjectRemovals.some((failure) => failure.projectId === member.id)) {
            failedProjectRemovals.push({
              projectId: member.id,
              reason: 'Project registration changed during removal.'
            })
          }
        } else if (row) {
          membersById.set(member.id, [...(membersById.get(member.id) ?? []), row])
        }
      }
      for (const projectId of new Set(targets.projectIds)) {
        if (failedProjectRemovals.some((failure) => failure.projectId === projectId)) {
          continue
        }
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
    },

    moveProjectToGroup: createProjectMove(set, get, writeMemberships),
    changeSidebarPlacementOrder: async (repo, expected, order) => {
      if (
        expected.groupId !== (repo.projectGroupId ?? null) ||
        !matchesMembership(expected, repo)
      ) {
        return false
      }
      const next = { ...expected, order }
      if (order === undefined) {
        delete next.order
      }
      await writeMemberships(replaceMembership(repo, expected, next))
      return true
    }
  }
}
