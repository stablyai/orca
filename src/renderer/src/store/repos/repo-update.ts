import type { AppState, AppStoreGet, AppStoreSet } from '../types'
import type { Repo } from '../../../../shared/repository/repo-types'
import { findRepoForHost, isSameRepoTarget, repoMatchesHostIdentity } from './repo-host-identity'
import { getRepoHostIdentityForParts } from '../../../../shared/repository/repo-host-identity'
import { callRuntimeRpc } from '../../runtime/rpc/calls/runtime-rpc-call'
import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import {
  REPO_UPDATE_CHECKS,
  sanitizeRepoUpdate,
  type RepoUpdate
} from '../../../../shared/rpc-contract/projects/repo-update'
import type { RepoSlice } from './repo-state'
import { adoptFromEndpoint } from '../host-catalog/endpoint-catalog-adoption'
import { getProjectSetupRuntimeTarget } from '../projects/project-host-routing'
import { mergeProjectCompatibilityForHostRepoChange } from './repo-catalog-identity'
import { repoUpdateForRuntimeRpc } from '../../../../shared/rpc-contract/projects/repo-update-params'
import { toRuntimeRepoIdSelector } from '#shared/repository/repo-selector'
import { WORKTREE_CREATE_HOST_OWNED_SETTINGS_RUNTIME_CAPABILITY } from '#shared/remote-runtime/protocol/worktree-runtime-capabilities'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { readCachedRuntimeEnvironmentCapability } from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import {
  buildSetupAgentStartupHookSettings,
  getRepoSetupAgentStartupPolicy
} from '#shared/workspace-setup/repo-hook-settings-defaults'

// The host checks the rest; dropping a field here would hide its refusal from the caller.
const CLIENT_CHECKS = {
  defaultJiraProject: REPO_UPDATE_CHECKS.defaultJiraProject,
  badgeColor: REPO_UPDATE_CHECKS.badgeColor,
  repoIcon: REPO_UPDATE_CHECKS.repoIcon,
  worktreeBasePath: REPO_UPDATE_CHECKS.worktreeBasePath,
  forkSyncMode: REPO_UPDATE_CHECKS.forkSyncMode,
  agentWorkspaceTrust: REPO_UPDATE_CHECKS.agentWorkspaceTrust,
  ghAccount: REPO_UPDATE_CHECKS.ghAccount,
  customWorktreeVisibilitySources: REPO_UPDATE_CHECKS.customWorktreeVisibilitySources,
  worktreeVisibilitySourcePreferences: REPO_UPDATE_CHECKS.worktreeVisibilitySourcePreferences
}

/** Servers without this capability may ignore the policy-only field, so they get the row's whole settings. */
function repoUpdateForOwner(
  updates: RepoUpdate,
  row: Repo,
  target: RuntimeClientTarget
): RepoUpdate {
  const { setupAgentStartupPolicy, ...others } = updates
  return setupAgentStartupPolicy &&
    target.kind === 'environment' &&
    !readCachedRuntimeEnvironmentCapability(
      target.environmentId,
      WORKTREE_CREATE_HOST_OWNED_SETTINGS_RUNTIME_CAPABILITY
    )
    ? {
        ...others,
        hookSettings: buildSetupAgentStartupHookSettings(row.hookSettings, setupAgentStartupPolicy)
      }
    : updates
}

export const updateRepoChainsByStore = new WeakMap<() => AppState, Map<string, Promise<boolean>>>()

export function getRepoUpdateChains(get: () => AppState): Map<string, Promise<boolean>> {
  let chains = updateRepoChainsByStore.get(get)
  if (!chains) {
    chains = new Map<string, Promise<boolean>>()
    updateRepoChainsByStore.set(get, chains)
  }
  return chains
}

export function createRepoUpdateActions(
  set: AppStoreSet,
  get: AppStoreGet
): Pick<RepoSlice, 'updateRepo'> {
  return {
    updateRepo: async (projectId, updates, options) => {
      const updateRepoChains = getRepoUpdateChains(get)
      // Why: pass options.hostId so a duplicate repo id across hosts resolves to the intended row, not the settings-focused fallback.
      const ownerRepo = findRepoForHost(get().repos, projectId, {
        settings: get().settings,
        hostId: options?.hostId
      })
      if (!ownerRepo) {
        return false
      }
      // Why: an explicit hostId is authoritative; route to that host's target rather than the currently-focused runtime.
      const ownerHasExplicitHost = Boolean(
        options?.hostId || ownerRepo.executionHostId?.trim() || ownerRepo.connectionId?.trim()
      )
      // Why: a row with no stamp is this app's own; ingest stamps every server row.
      const ownerHostId = getRepoExecutionHostId(ownerRepo)
      const ownerTarget = getProjectSetupRuntimeTarget(ownerHostId)
      const updateChainKey = getRepoHostIdentityForParts(projectId, ownerHostId)
      const applyRepoUpdate = async () => {
        if (options?.expectedRepo) {
          // A paired server accepts only a bare repo ID. Refuse ambiguous or replaced registrations.
          const matches = get().repos.filter((r) =>
            repoMatchesHostIdentity(r, projectId, ownerHostId)
          )
          if (matches.length !== 1 || !isSameRepoTarget(matches[0], options.expectedRepo)) {
            return false
          }
        }
        // Why at dispatch: an earlier queued update (an account change) may legitimately replace the owner.
        const row =
          get().repos.find((r) => repoMatchesHostIdentity(r, projectId, ownerHostId)) ?? ownerRepo
        const sourceOwner = get().githubSourceCollections?.capture(row)
        try {
          const sanitizedUpdates = sanitizeRepoUpdate(updates, CLIENT_CHECKS)
          const target = ownerTarget
          const ownerUpdates = repoUpdateForOwner(sanitizedUpdates, row, target)
          const updatedRepo =
            target.kind === 'local'
              ? await window.api.repos.update({
                  repoId: projectId,
                  updates: ownerUpdates,
                  ...(ownerHasExplicitHost ? { hostId: ownerHostId } : {})
                })
              : (
                  await callRuntimeRpc(
                    target,
                    'repo.update',
                    {
                      repo: toRuntimeRepoIdSelector(projectId),
                      updates: repoUpdateForRuntimeRpc(ownerUpdates)
                    },
                    { timeoutMs: 15_000 }
                  )
                ).repo
          if (
            sanitizedUpdates.setupAgentStartupPolicy &&
            (!updatedRepo ||
              getRepoSetupAgentStartupPolicy(updatedRepo) !==
                sanitizedUpdates.setupAgentStartupPolicy)
          ) {
            return false
          }
          if (
            sanitizedUpdates.projectGroupOrder !== undefined &&
            (!updatedRepo ||
              (updatedRepo.projectGroupOrder ?? null) !== sanitizedUpdates.projectGroupOrder)
          ) {
            return false
          }
          // A host from before dictionaries drops the field and still answers with its row.
          if (
            sanitizedUpdates.dictationTerms !== undefined &&
            JSON.stringify(updatedRepo?.dictationTerms ?? []) !==
              JSON.stringify(sanitizedUpdates.dictationTerms)
          ) {
            return false
          }
          // A host from before hidden projects drops the field, which would otherwise read as hidden.
          if (
            sanitizedUpdates.hiddenAt !== undefined &&
            (updatedRepo?.hiddenAt ?? null) !== sanitizedUpdates.hiddenAt
          ) {
            return false
          }
          // A host from before per-repo browser profiles drops the field and still answers with its row.
          if (
            sanitizedUpdates.browserProfileId !== undefined &&
            (updatedRepo?.browserProfileId ?? null) !== sanitizedUpdates.browserProfileId
          ) {
            return false
          }
          // A host from before Markdown exclusions drops the field and still answers with its row.
          if (
            sanitizedUpdates.markdownExcludedPaths !== undefined &&
            JSON.stringify(updatedRepo?.markdownExcludedPaths ?? []) !==
              JSON.stringify(sanitizedUpdates.markdownExcludedPaths)
          ) {
            return false
          }
          set((s) => {
            const nextRepos = s.repos.map((r) => {
              const matchesOwner = ownerHasExplicitHost
                ? repoMatchesHostIdentity(r, projectId, ownerHostId)
                : repoMatchesHostIdentity(r, projectId, ownerHostId) || r === ownerRepo
              if (!matchesOwner) {
                return r
              }
              if (sourceOwner && !s.githubSourceCollections?.owns(sourceOwner)) {
                return r
              }
              if (updatedRepo) {
                return (
                  s.githubSourceCollections?.adopt(
                    adoptFromEndpoint(target, { kind: 'repo', row: updatedRepo })
                  ) ?? adoptFromEndpoint(target, { kind: 'repo', row: updatedRepo })
                )
              }
              let mergedRepo: Repo = r
              const {
                projectGroupOrder: _projectGroupOrder,
                sourceControlAi,
                externalWorktreeDiscoverySuppressedAt,
                hiddenAt,
                ghAccount,
                externalWorktreeVisibility,
                agentWorktreeVisibility,
                workspaceCleanupPolicy,
                browserProfileId,
                ...updatesWithoutClearSentinels
              } = sanitizedUpdates
              mergedRepo = { ...mergedRepo, ...updatesWithoutClearSentinels }
              if (sourceControlAi === null) {
                const { sourceControlAi: _sourceControlAi, ...repoWithoutSourceControlAi } =
                  mergedRepo
                mergedRepo = repoWithoutSourceControlAi
              } else if (sourceControlAi !== undefined) {
                mergedRepo = { ...mergedRepo, sourceControlAi }
              }
              if (externalWorktreeVisibility === null) {
                const { externalWorktreeVisibility: _visibility, ...repoWithoutVisibility } =
                  mergedRepo
                mergedRepo = { ...repoWithoutVisibility, externalWorktreeVisibilityLegacy: false }
              } else if (externalWorktreeVisibility !== undefined) {
                mergedRepo = { ...mergedRepo, externalWorktreeVisibility }
              }
              if (agentWorktreeVisibility === null) {
                const { agentWorktreeVisibility: _agentVisibility, ...repoWithoutAgentVisibility } =
                  mergedRepo
                mergedRepo = repoWithoutAgentVisibility
              } else if (agentWorktreeVisibility !== undefined) {
                mergedRepo = { ...mergedRepo, agentWorktreeVisibility }
              }
              if (externalWorktreeDiscoverySuppressedAt === null) {
                const {
                  externalWorktreeDiscoverySuppressedAt: _suppressedAt,
                  ...repoWithoutSuppression
                } = mergedRepo
                mergedRepo = repoWithoutSuppression
              } else if (externalWorktreeDiscoverySuppressedAt !== undefined) {
                mergedRepo = { ...mergedRepo, externalWorktreeDiscoverySuppressedAt }
              }
              if (hiddenAt === null) {
                const { hiddenAt: _hiddenAt, ...repoWithoutHiddenAt } = mergedRepo
                mergedRepo = repoWithoutHiddenAt
              } else if (hiddenAt !== undefined) {
                mergedRepo = { ...mergedRepo, hiddenAt }
              }
              if (ghAccount === null) {
                const { ghAccount: _ghAccount, ...repoWithoutGhAccount } = mergedRepo
                mergedRepo = repoWithoutGhAccount
              } else if (ghAccount !== undefined) {
                mergedRepo = { ...mergedRepo, ghAccount }
              }
              if (workspaceCleanupPolicy === null) {
                const { workspaceCleanupPolicy: _policy, ...repoWithoutCleanupPolicy } = mergedRepo
                mergedRepo = repoWithoutCleanupPolicy
              } else if (workspaceCleanupPolicy !== undefined) {
                mergedRepo = { ...mergedRepo, workspaceCleanupPolicy }
              }
              if (browserProfileId === null) {
                const { browserProfileId: _browserProfileId, ...repoWithoutBrowserProfile } =
                  mergedRepo
                mergedRepo = repoWithoutBrowserProfile
              } else if (browserProfileId !== undefined) {
                mergedRepo = { ...mergedRepo, browserProfileId }
              }
              return s.githubSourceCollections?.adopt(mergedRepo) ?? mergedRepo
            })
            return {
              repos: nextRepos,
              ...mergeProjectCompatibilityForHostRepoChange({
                previous: { projects: s.projects, projectHostSetups: s.projectHostSetups },
                nextRepos,
                hostId: ownerHostId
              }),
              folderWorkspacePathStatuses: {}
            }
          })
          return true
        } catch (err) {
          console.error('Failed to update repo:', err)
          return false
        }
      }
      const previous = updateRepoChains.get(updateChainKey)
      // Persisted nested settings replace whole values; serialize per repo so slow replies cannot overwrite newer edits.
      const next = previous
        ? previous.catch(() => undefined).then(applyRepoUpdate)
        : applyRepoUpdate()
      updateRepoChains.set(updateChainKey, next)
      const cleanup = () => {
        if (updateRepoChains.get(updateChainKey) === next) {
          updateRepoChains.delete(updateChainKey)
        }
      }
      void next.then(cleanup, cleanup)
      return next
    }
  }
}
