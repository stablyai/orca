import type { AppState, AppStoreGet, AppStoreSet } from '../types'
import type { Repo } from '../../../../shared/repository/repo-types'
import { sanitizeRepoIcon } from '../../../../shared/repository/appearance/repo-icon'
import { normalizeRepoBadgeColor } from '../../../../shared/repository/appearance/repo-badge-color'
import { normalizeGhAccountBinding } from '../../../../shared/github/accounts/account-binding'
import { normalizeJiraProjectReference } from '../../../../shared/jira/jira-project-reference'
import { sanitizeAgentWorkspaceTrustDecision } from '../../../../shared/agent-launch/permissions/agent-workspace-trust-decision'
import { findRepoForHost, isSameRepoTarget, repoMatchesHostIdentity } from './repo-host-identity'
import { getRepoHostIdentityForParts } from '../../../../shared/repository/repo-host-identity'
import { callRuntimeRpc } from '../../runtime/rpc/calls/runtime-rpc-call'
import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import {
  normalizeCustomWorktreeVisibilitySources,
  normalizeWorktreeVisibilitySourcePreferences
} from '../../../../shared/worktree/visibility/visibility-sources'
import type { RepoSlice, RepoUpdate } from './repo-state'
import { adoptFromEndpoint } from '../host-catalog/endpoint-catalog-adoption'
import { getProjectSetupRuntimeTarget } from '../projects/project-host-routing'
import { mergeProjectCompatibilityForHostRepoChange } from './repo-catalog-identity'
import { repoUpdateForRuntimeRpc } from '../../../../shared/rpc-contract/projects/repo-update-params'
import { toRuntimeRepoIdSelector } from '#shared/repository/repo-selector'
import { WORKTREE_CREATE_HOST_OWNED_SETTINGS_RUNTIME_CAPABILITY } from '#shared/remote-runtime/protocol/worktree-runtime-capabilities'
import type { RepoHookSettings } from '#shared/workspace-setup/orca-yaml-hook-types'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { readCachedRuntimeEnvironmentCapability } from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import {
  applyHookSettingsChanges,
  getRepoSetupAgentStartupPolicy
} from '#shared/workspace-setup/repo-hook-settings-defaults'

export function sanitizeRepoUpdate(updates: RepoUpdate): RepoUpdate {
  const sanitized = { ...updates }
  if ('defaultJiraProject' in sanitized) {
    const reference = normalizeJiraProjectReference(sanitized.defaultJiraProject)
    if (reference === undefined) {
      delete sanitized.defaultJiraProject
    } else {
      sanitized.defaultJiraProject = reference
    }
  }
  if ('badgeColor' in sanitized) {
    const badgeColor = normalizeRepoBadgeColor(sanitized.badgeColor)
    if (!badgeColor) {
      delete sanitized.badgeColor
    } else {
      sanitized.badgeColor = badgeColor
    }
  }
  if ('repoIcon' in sanitized) {
    const repoIcon = sanitizeRepoIcon(sanitized.repoIcon)
    if (repoIcon === undefined) {
      delete sanitized.repoIcon
    } else {
      sanitized.repoIcon = repoIcon
    }
  }
  if ('worktreeBasePath' in sanitized && sanitized.worktreeBasePath !== undefined) {
    sanitized.worktreeBasePath = sanitized.worktreeBasePath.trim() || undefined
  }
  if (
    'forkSyncMode' in sanitized &&
    sanitized.forkSyncMode !== undefined &&
    sanitized.forkSyncMode !== 'ask' &&
    sanitized.forkSyncMode !== 'safe-auto' &&
    sanitized.forkSyncMode !== 'off'
  ) {
    delete sanitized.forkSyncMode
  }
  if (
    'agentWorkspaceTrust' in sanitized &&
    sanitizeAgentWorkspaceTrustDecision(sanitized.agentWorkspaceTrust) === undefined
  ) {
    delete sanitized.agentWorkspaceTrust
  }
  if ('ghAccount' in sanitized && sanitized.ghAccount != null) {
    const normalized = normalizeGhAccountBinding(sanitized.ghAccount)
    if (!normalized) {
      delete sanitized.ghAccount
    } else {
      sanitized.ghAccount = normalized
    }
  }
  if ('customWorktreeVisibilitySources' in sanitized) {
    const sources = normalizeCustomWorktreeVisibilitySources(
      sanitized.customWorktreeVisibilitySources
    )
    if (!sources) {
      delete sanitized.customWorktreeVisibilitySources
    } else {
      sanitized.customWorktreeVisibilitySources = sources
    }
  }
  if ('worktreeVisibilitySourcePreferences' in sanitized) {
    const preferences = normalizeWorktreeVisibilitySourcePreferences(
      sanitized.worktreeVisibilitySourcePreferences
    )
    if (!preferences) {
      delete sanitized.worktreeVisibilitySourcePreferences
    } else {
      sanitized.worktreeVisibilitySourcePreferences = preferences
    }
  }
  return sanitized
}

/** Servers can change only the startup policy alone; other changes, and older servers, get the row's whole settings. */
function repoUpdateForOwner(
  updates: RepoUpdate,
  row: Repo,
  target: RuntimeClientTarget
): RepoUpdate & Pick<RepoHookSettings, 'setupAgentStartupPolicy'> {
  const { hookSettingsChanges, ...others } = updates
  if (hookSettingsChanges && Object.keys(hookSettingsChanges).length === 0) {
    return others
  }
  if (!hookSettingsChanges || target.kind !== 'environment') {
    return updates
  }
  const { setupAgentStartupPolicy, ...otherChanges } = hookSettingsChanges
  return setupAgentStartupPolicy &&
    Object.keys(otherChanges).length === 0 &&
    readCachedRuntimeEnvironmentCapability(
      target.environmentId,
      WORKTREE_CREATE_HOST_OWNED_SETTINGS_RUNTIME_CAPABILITY
    )
    ? { ...others, setupAgentStartupPolicy }
    : { ...others, hookSettings: applyHookSettingsChanges(row.hookSettings, hookSettingsChanges) }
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
          const sanitizedUpdates = sanitizeRepoUpdate(updates)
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
          const startupPolicy = sanitizedUpdates.hookSettingsChanges?.setupAgentStartupPolicy
          if (
            sanitizedUpdates.hookSettingsChanges &&
            (!updatedRepo ||
              (startupPolicy && getRepoSetupAgentStartupPolicy(updatedRepo) !== startupPolicy))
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
