import { withoutTextsOfRemovedWorkspaces } from '../../lib/workspace/persistence/stranded-editor-drafts'
import { isRemoteRuntimePtyId } from '../../../../shared/remote-runtime/remote-runtime-pty-id'
import type { AppStoreGet, AppStoreSet } from '../types'
import { getRepoIdFromWorktreeId } from '../../../../shared/worktree/id'
import {
  getWorktreeVisitKey,
  pruneRepoVisitTimestamps
} from '@/lib/workspace/activation/worktree-visit-recency'
import { omitSparsePresetsForRepos } from '../slices/worktrees/create/sparse-presets'
import { repoMatchesHostIdentity, worktreeBelongsToHost } from './repo-host-identity'
import { removeRepoOnOwner } from './repo-owner-removal'
import { findProjectUsingRepo } from '#shared/project/catalog/project-member-removal'
import { hasRuntimeRpcErrorCode } from '../../../../shared/remote-runtime/rpc/runtime-rpc-error-code'
import { ipcOrRuntimeTargetForHostId } from '../../runtime/rpc/targets/runtime-client-target'
import { evictCachedPairedHostOrcaHookTrust } from '../../runtime/repo-hooks/remote-orca-hook-trust'
// oxfmt-ignore
import { getRepoExecutionHostId, LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { destroyRecipeVmBeforeProjectRemoval } from './recipe-vm-project-removal'
import { stopRuntimeProjectTerminalsBeforeRemoval } from './runtime-project-terminal-stop'
import type { RepoSlice } from './repo-state'
import { mergeProjectCompatibilityForHostRepoChange } from './repo-catalog-identity'
import {
  closeRemovedHostTwinState,
  collectRemovedHostTwins
} from './repo-removal-host-twin-teardown'
import { twinSelectionPatch } from './repo-removal-host-twin-attribution'
import * as chatDrafts from '../slices/worktrees/teardown/removed-worktree-chat-drafts'
import {
  flushPurgedWorkspaceEdits,
  holdConfirmedDiscards,
  noticeRemovedUnsavedFiles
} from '../slices/worktrees/teardown/removed-workspace-unsaved-files'
import { worktreePurgeClosedFileIds } from '../slices/worktrees/teardown/worktree-purge-closed-files'
import {
  isRuntimeHostUnreachableError,
  recordPendingRuntimeRepoRemoval
} from './pending-runtime-repo-removals'
import { toastProjectRemovalFailure } from './repo-removal-failure-toast'
import { replayPendingRuntimeRepoRemovalsIfReady } from './pending-runtime-repo-removal-replay'
import { isRuntimeEnvironmentRegistered } from './runtime-environment-registration'
import { replaceKeptWorktreeIdsOfHost } from '../slices/worktrees/listing/kept-worktree-ids-by-host'
import { getKnownRepoWorktreeIds } from './repo-worktree-ids'

/** removeProject body; createRepoSlice keeps the enclosing-removal scope eager and loads this on first use. */
export function createRemoveProjectBody(
  set: AppStoreSet,
  get: AppStoreGet,
  removedSshProjects?: Promise<ReadonlySet<string>>
): Pick<RepoSlice, 'removeProject'> {
  const actions: Pick<RepoSlice, 'removeProject'> = {
    removeProject: async (projectId, options) => {
      let hostUnreachable = false
      const releaseDiscards = holdConfirmedDiscards(options.confirmedDiscards)
      try {
        // Why: exact host match only; the unique-candidate/focused fallbacks could pick another host's row (#13071).
        const ownerRepo = get().repos.find((repo) =>
          repoMatchesHostIdentity(repo, projectId, options.hostId)
        )
        if (!ownerRepo) {
          return
        }
        const ownerHostId = getRepoExecutionHostId(ownerRepo)
        // Why only awaited for a VM: concurrent removals of one row must reach the host together.
        const vmDestroy = removedSshProjects
          ? false
          : destroyRecipeVmBeforeProjectRemoval(
              get(),
              ownerRepo,
              ownerHostId,
              getKnownRepoWorktreeIds(get(), projectId, ownerHostId)
            )
        const vmServerDestroyed = vmDestroy !== false && (await vmDestroy)
        // Why: derive the target from the owner row's host so an SSH host removal never routes repo.rm to the focused runtime.
        const target = ipcOrRuntimeTargetForHostId(ownerHostId)
        if (!target) {
          throw new Error('The project host is unresolved. Refresh and retry.')
        }
        const knownWorktreeIds = getKnownRepoWorktreeIds(get(), projectId, ownerHostId)
        // Why before the host call: its announcement can start a listing refresh that drops these tabs.
        const preCallTwins = collectRemovedHostTwins(get(), knownWorktreeIds, ownerHostId)
        const removedTwinEntityIds = new Set(
          preCallTwins.byHost.flatMap(({ removed }) => [
            ...removed.terminalTabIds,
            ...removed.conversationIds
          ])
        )
        const chatDraftKeys = chatDrafts.captureWorkspaceChatDraftKeys(
          get(),
          knownWorktreeIds.map((workspaceId) => ({
            workspaceId,
            executionHostId: ownerHostId,
            ...(preCallTwins.twinHostIds.has(workspaceId)
              ? { onlyEntityIds: removedTwinEntityIds }
              : {})
          }))
        )
        // Why: a stopped or forgotten server leaves rows nothing can reach; only this desktop's copy goes.
        // A local-only removal treats the unreachable server like a gone one; repo.rm replays on reconnect.
        const removeLocallyOnly = target.kind === 'environment' && options.localOnly === true
        const hostGone =
          target.kind === 'environment' &&
          !vmServerDestroyed &&
          (removeLocallyOnly || !(await isRuntimeEnvironmentRegistered(target.environmentId)))
        if (target.kind === 'environment' && !vmServerDestroyed && !hostGone) {
          // A cached link may be stale. Leave the decision and terminal stop to repo.rm.
          const { projects, projectHostSetups } = get()
          if (!findProjectUsingRepo(ownerRepo, projects, projectHostSetups)) {
            await stopRuntimeProjectTerminalsBeforeRemoval(
              target.environmentId,
              projectId,
              // Why re-read: the registration await can let a listing refresh add worktrees.
              getKnownRepoWorktreeIds(get(), projectId, ownerHostId)
            )
          }
        }
        try {
          // Why: destroying the VM took its server, and the catalog holding this row, with it.
          if (removedSshProjects) {
            if (!(await removedSshProjects).has(projectId)) {
              return
            }
            const live = get().repos.find((repo) =>
              repoMatchesHostIdentity(repo, projectId, ownerHostId)
            )
            if (live && (live.addedAt !== ownerRepo.addedAt || live.path !== ownerRepo.path)) {
              return
            }
          } else if (!vmServerDestroyed && !hostGone) {
            // Why: always host-scoped; this catalog may be stale and miss a same-id row on another host (#13071).
            await removeRepoOnOwner(target, projectId, ownerHostId)
          }
        } catch (err) {
          // Why: the owner already dropped this project, so purge the local ghost row instead of aborting (#11994).
          if (!hasRuntimeRpcErrorCode(err, 'repo_not_found')) {
            hostUnreachable = target.kind === 'environment' && isRuntimeHostUnreachableError(err)
            throw err
          }
        }
        chatDrafts.deleteProjectChatDrafts(projectId, ownerHostId)
        if (removeLocallyOnly && !vmServerDestroyed) {
          // Before the purge: a catalog refresh it triggers must already be fenced.
          recordPendingRuntimeRepoRemoval(target.environmentId, projectId)
          replayPendingRuntimeRepoRemovalsIfReady(target.environmentId)
        }
        if (target.kind === 'environment') {
          // Explicit removal sweeps this desktop’s persisted host rows; startup never does (#17776). Paired web stores none and its bridge throws synchronously.
          try {
            await window.api.repos.removeForHost({ repoId: projectId, hostId: ownerHostId })
          } catch (error) {
            console.warn('[repos] failed to drop paired-host project residue', error)
          }
        }

        if (target.kind === 'environment' && (removeLocallyOnly || vmServerDestroyed || hostGone)) {
          evictCachedPairedHostOrcaHookTrust(ownerHostId, projectId)
        } else {
          get().clearOrcaHookTrustForRepo(projectId, ownerHostId, { silent: true })
        }
        const evictCaches = async () => {
          get().evictGitHubRepoCaches(projectId, ownerRepo.path, ownerHostId)
          const { clearRepoSlugCacheEntry } =
            await import('../../lib/workspace/catalog/repo-slug-index')
          clearRepoSlugCacheEntry(projectId)
        }
        // SSH cleanup is committed. Retire drafts before tab teardown and cache invalidation can fail.
        if (removedSshProjects) {
          chatDrafts.deleteWorkspaceChatDrafts(chatDraftKeys)
        } else {
          await evictCaches()
        }

        const worktreeIds = [
          ...new Set([
            ...knownWorktreeIds,
            ...getKnownRepoWorktreeIds(get(), projectId, ownerHostId)
          ])
        ]
        // Why rechecked: a concurrent removal of the other copy leaves no survivor to share with.
        const twins = collectRemovedHostTwins(get(), worktreeIds, ownerHostId)
        const exclusiveWorktreeIds = worktreeIds.filter((id) => !twins.twinHostIds.has(id))
        const localAgentContextProjectIds =
          ownerHostId === LOCAL_EXECUTION_HOST_ID
            ? [
                projectId,
                ...(get().worktreesByRepo[projectId] ?? [])
                  .filter((worktree) => worktreeBelongsToHost(worktree, ownerHostId))
                  .flatMap((worktree) => (worktree.projectId ? [worktree.projectId] : []))
              ]
            : []
        // Backstop for the host's sweep, which a spent budget or reloading graph can cut short.
        for (const wId of exclusiveWorktreeIds) {
          const tabs = get().tabsByWorktree[wId] ?? []
          for (const tab of tabs) {
            for (const ptyId of get().ptyIdsByTabId[tab.id] ?? []) {
              if (!isRemoteRuntimePtyId(ptyId)) {
                window.api.pty.kill(ptyId)
              }
            }
          }
        }

        // Canonical purge clears all worktree maps before set while tabs remain readable; manual deletion leaked state.
        const purgeTargets = worktreeIds.map((id) => ({ id, hostId: ownerHostId }))
        flushPurgedWorkspaceEdits(get(), purgeTargets)
        // Why before the twin close: it closes tabs one by one; the purge below shares this batch.
        const keepEditorBuffer = noticeRemovedUnsavedFiles(
          get(),
          worktreePurgeClosedFileIds(get(), purgeTargets),
          options.confirmedDiscards
        )
        closeRemovedHostTwinState(get, set, twins, preCallTwins, keepEditorBuffer)
        get().purgeWorktreeTerminalState(exclusiveWorktreeIds)
        if (!removedSshProjects) {
          chatDrafts.deleteWorkspaceChatDrafts(chatDraftKeys)
        }
        get().clearLocalDetectedAgentContextsForProjects(localAgentContextProjectIds)

        set((s) => {
          const nextWorktrees = { ...s.worktreesByRepo }
          const remainingWorktrees = (nextWorktrees[projectId] ?? []).filter(
            (worktree) => !worktreeBelongsToHost(worktree, ownerHostId)
          )
          if (remainingWorktrees.length > 0) {
            nextWorktrees[projectId] = remainingWorktrees
          } else {
            delete nextWorktrees[projectId]
          }
          const nextDetectedWorktrees = { ...s.detectedWorktreesByRepo }
          const detected = nextDetectedWorktrees[projectId]
          if (detected) {
            const remainingDetected = detected.worktrees.filter(
              (worktree) => !worktreeBelongsToHost(worktree, ownerHostId)
            )
            if (remainingDetected.length > 0) {
              nextDetectedWorktrees[projectId] = {
                ...detected,
                ...replaceKeptWorktreeIdsOfHost(detected, ownerHostId, null),
                worktrees: remainingDetected
              }
            } else {
              delete nextDetectedWorktrees[projectId]
            }
          }
          // Why no tab/layout/editor writes here: purgeWorktreeTerminalState above already dropped them.
          const worktreeIdSet = new Set(worktreeIds)
          const removedVisitKeys = new Set(
            worktreeIds.map((worktreeId) => getWorktreeVisitKey(worktreeId, ownerHostId))
          )
          const nextRepos = s.repos.filter(
            (r) => !repoMatchesHostIdentity(r, projectId, ownerHostId)
          )
          // Without sibling ownership, remove all timestamps including unhydrated SSH entries; otherwise keep cleanup host-scoped.
          const repoIdFullyRemoved = !nextRepos.some((r) => r.id === projectId)
          const nextLastVisitedAtByWorktreeId = pruneRepoVisitTimestamps(
            s.lastVisitedAtByWorktreeId,
            (id, rawId) =>
              Boolean(ownerHostId && removedVisitKeys.has(id)) ||
              (!ownerHostId && worktreeIdSet.has(rawId)) ||
              (repoIdFullyRemoved && getRepoIdFromWorktreeId(rawId) === projectId)
          )
          return {
            repos: nextRepos,
            // Why: drop removed repos' sparse-preset maps so they don't outlive the repo for the whole session.
            ...omitSparsePresetsForRepos(s, nextRepos),
            ...mergeProjectCompatibilityForHostRepoChange({
              previous: { projects: s.projects, projectHostSetups: s.projectHostSetups },
              nextRepos,
              hostId: ownerHostId
            }),
            activeRepoId: s.activeRepoId === projectId ? null : s.activeRepoId,
            ...twinSelectionPatch(s, twins.twinHostIds, ownerHostId),
            filterRepoIds: s.filterRepoIds.filter((id) => id !== projectId),
            worktreesByRepo: nextWorktrees,
            detectedWorktreesByRepo: nextDetectedWorktrees,
            lastVisitedAtByWorktreeId: nextLastVisitedAtByWorktreeId,
            strandedEditorDrafts: withoutTextsOfRemovedWorkspaces(
              s.strandedEditorDrafts,
              (key) => repoIdFullyRemoved && getRepoIdFromWorktreeId(key) === projectId
            ),
            folderWorkspacePathStatuses: {},
            sortEpoch: s.sortEpoch + 1,
            // Why: removing the last repo must reset activeView + clear activeWorktreeId so App renders Landing, not an empty settings/terminal pane.
            ...(nextRepos.length === 0
              ? {
                  activeView: 'terminal' as const,
                  activeWorktreeId: null,
                  activeWorkspaceKey: null,
                  activeWorkspaceExecutionHostId: null,
                  activeRepoId: null
                }
              : {})
          }
        })
        if (removedSshProjects) {
          await evictCaches()
        }
      } catch (err) {
        console.error('Failed to remove repo:', err)
        // Why: bulk and background callers aggregate their own failures, so only opted-in single-project entry points toast (#11994).
        if (options.errorFeedback === 'toast') {
          toastProjectRemovalFailure(err, {
            hostUnreachable,
            removeLocally: () =>
              void get().removeProject(projectId, { ...options, localOnly: true })
          })
        } else if (typeof options.errorFeedback === 'function') {
          options.errorFeedback(err)
        }
      } finally {
        releaseDiscards()
      }
    }
  }
  return actions
}
