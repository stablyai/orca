import type { StateCreator } from 'zustand'
import type { AppState } from '../types'
import type { RepoSlice } from '../repos/repo-state'
import type { Repo } from '../../../../shared/repository/repo-types'
import { matchesMembership } from '../../../../shared/project/groups/project-group-membership-overrides'
import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { isSameRepoRow } from '../repos/repo-host-identity'
import { mergeProjectCompatibilityForHostRepoChange } from '../repos/repo-catalog-identity'
import { adoptFromEndpoint } from '../host-catalog/endpoint-catalog-adoption'
import { callRuntimeRpc } from '../../runtime/rpc/calls/runtime-rpc-call'
import { ipcOrRuntimeTargetForHostId } from '../../runtime/rpc/targets/runtime-client-target'
import { isProjectGroupJoinableFromCatalog } from './project-group-owner-routing'
import {
  serializeProjectMoves,
  localMembershipEdit,
  replaceMembership,
  type createMembershipWriter
} from './sidebar-membership'
import { readIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'

function notifyProjectMoveFailed(error?: unknown): void {
  toast.error(translate('auto.store.slices.repos.moveProjectFailed', 'Could not move project'), {
    description: readIpcErrorMessage(error)
  })
}

export function createProjectMove(
  set: Parameters<StateCreator<AppState>>[0],
  get: () => AppState,
  writeMemberships: ReturnType<typeof createMembershipWriter>
): RepoSlice['moveProjectToGroup'] {
  return serializeProjectMoves(async (project, groupId, order, options) => {
    const fail = (notify: () => void): false => {
      if (options?.errorFeedback !== 'silent') {
        notify()
      }
      return false
    }
    try {
      const repo = get().repos.find((candidate) => isSameRepoRow(candidate, project))
      const repoHostId = repo ? getRepoExecutionHostId(repo) : null
      const target = repoHostId ? ipcOrRuntimeTargetForHostId(repoHostId) : null
      if (!repo || !repoHostId || !target) {
        return fail(notifyProjectMoveFailed)
      }
      const groups = get().projectGroups.filter((group) => group.id === groupId)
      const own = groups.filter((group) =>
        isProjectGroupJoinableFromCatalog([group], group.id, target)
      )
      const choices = own.length ? own : groups
      if (groupId !== null && choices.length !== 1) {
        return fail(notifyProjectMoveFailed)
      }
      const localEdit = localMembershipEdit(get(), repo, target, choices[0], order)
      if (localEdit) {
        await writeMemberships(localEdit)
        return true
      }
      // Flush the old overlay before asking a different store to commit the native assignment.
      const previous = get().projectGroupMembershipOverrides.find((entry) =>
        matchesMembership(entry, repo)
      )
      if (previous) {
        await writeMemberships(replaceMembership(repo, previous))
      }
      let moved: Repo | null
      try {
        moved =
          target.kind === 'local'
            ? await window.api.projectGroups.moveProject({
                projectId: repo.id,
                groupId,
                order,
                hostId: repoHostId
              })
            : (
                await callRuntimeRpc<{ repo: Repo | null }>(
                  target,
                  'projectGroup.moveProject',
                  // Why connectionId: the server's own twins differ only by their SSH target there.
                  { repo: repo.id, groupId, order, connectionId: repo.connectionId ?? null },
                  { timeoutMs: 15_000 }
                )
              ).repo
        if (!moved || (moved.projectGroupId ?? null) !== groupId) {
          throw new Error('Project group assignment failed')
        }
      } catch (error) {
        if (previous) {
          await writeMemberships(replaceMembership(repo, undefined, previous))
        }
        throw error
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
      return true
    } catch (err) {
      console.error('Failed to move repo to group:', err)
      return fail(() => notifyProjectMoveFailed(err))
    }
  })
}
