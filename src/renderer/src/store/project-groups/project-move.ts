import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { persistedUIValuesEqual } from '#shared/collections/persisted-ui-equality'
import type { AppStoreGet, AppStoreSet } from '../types'
import type { RepoSlice } from '../repos/repo-state'
import type { Repo } from '#shared/repository/repo-types'
import { getLastRootProjectRank } from '#shared/sidebar-list/sections/root-project-order'
import {
  matchesMembership,
  sidebarRepos
} from '#shared/project/groups/project-group-membership-overrides'
import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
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
import { notifyProjectMoveFailed } from './project-move-failure-toast'

export function createProjectMove(
  set: AppStoreSet,
  get: AppStoreGet,
  writeMemberships: ReturnType<typeof createMembershipWriter>
): RepoSlice['moveProjectToGroup'] {
  const savingRootOrders = new Set<number>()
  function reserveRootOrder(groupId: string | null, order?: number): number | undefined {
    if (groupId !== null || order !== undefined) {
      return undefined
    }
    const state = get()
    const last = getLastRootProjectRank(sidebarRepos(state), state.projectGroups)
    const next = Math.max(last, ...savingRootOrders) + 1
    savingRootOrders.add(next)
    return next
  }

  return serializeProjectMoves(async (project, groupId, order, options) => {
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
      const groups = get().projectGroups.filter((group) => group.id === groupId)
      const own = groups.filter((group) =>
        isProjectGroupJoinableFromCatalog([group], group.id, target)
      )
      const choices = own.length ? own : groups
      // Older catalogs can silently ungroup a repo when the requested destination is missing.
      if (groupId !== null && (options?.nativeOnly ? own : choices).length !== 1) {
        return fail(notifyProjectMoveFailed)
      }
      appendedOrder = reserveRootOrder(groupId, order)
      order = appendedOrder ?? order
      const localEdit = options?.nativeOnly
        ? null
        : localMembershipEdit(get(), repo, target, choices[0], order)
      if (localEdit) {
        await writeMemberships(localEdit)
        return true
      }
      // Check the shared snapshot but keep the placement durable until native success.
      const previous = get().projectGroupMembershipOverrides.find((entry) =>
        matchesMembership(entry, repo)
      )
      if (previous && !options?.nativeOnly) {
        await writeMemberships(replaceMembership(repo, previous, previous))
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
                await callRuntimeRpc(
                  target,
                  'projectGroup.moveProject',
                  // Why connectionId: the server's own twins differ only by their SSH target there.
                  { repo: repo.id, groupId, order, connectionId: repo.connectionId ?? null },
                  { timeoutMs: 15_000 }
                )
              ).repo
      } catch (error) {
        if (!previous) {
          throw error
        }
        // A disconnected reply can follow a successful write. Read the owner directly.
        const rows =
          target.kind === 'local'
            ? await window.api.repos.list()
            : (
                await callRuntimeRpc<Exclude<RpcResultByMethod['repo.list'], { unchanged: true }>>(
                  target,
                  'repo.list',
                  undefined,
                  {
                    timeoutMs: 15_000
                  }
                )
              ).repos
        moved =
          rows.find((row) =>
            isSameRepoRow(adoptFromEndpoint(target, { kind: 'repo', row }), repo)
          ) ?? null
        if (
          !moved ||
          (moved.projectGroupId ?? null) !== groupId ||
          (order !== undefined && moved.projectGroupOrder !== order)
        ) {
          throw error
        }
      }
      if (!moved || (moved.projectGroupId ?? null) !== groupId) {
        throw new Error('Project group assignment failed')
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
      if (previous && !options?.nativeOnly) {
        // The owner already committed. Retry only the conditional cleanup, never the move.
        const clear = replaceMembership(repo, previous)
        try {
          await writeMemberships(clear).catch(() => writeMemberships(clear))
        } catch (error) {
          if (
            !get().projectGroupMembershipOverrides.some((entry) =>
              persistedUIValuesEqual(entry, previous)
            )
          ) {
            return true
          }
          console.warn('Native project move confirmed, sidebar placement retained', error)
          if (options?.errorFeedback !== 'silent') {
            toast.warning(
              translate(
                'auto.store.slices.repos.placementRetained',
                'Project moved, but the sidebar still shows a saved placement.'
              )
            )
          }
        }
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
  })
}
