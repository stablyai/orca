// Which cleanup rules are on, without loading the runner, its Git evidence or chat-history sweeps.
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import type { RuntimeClientEvent } from '../../../shared/remote-runtime/session-graph/runtime-client-events'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { withoutWslMovedRepos } from '../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
import { runtimeVisibleRepos } from '../../runtime/workspaces/catalog/runtime-visible-catalog'
import { isFolderRepo } from '../../../shared/repository/repo-kind'
import type { Repo } from '../../../shared/repository/repo-types'
import { isRepoOnCatalogHost } from '../../../shared/execution-host/execution-host'
import {
  hasEnabledWorkspaceCleanupRule,
  resolveWorkspaceCleanupPolicy,
  WORKSPACE_CLEANUP_RULE_KEYS
} from '../../../shared/workspace-cleanup/workspace-cleanup-policy'

/** Repos whose checkouts this process owns; a host served by its own orcad is that server's to clean. */
export function listWorkspaceCleanupOwnedRepos(store: RuntimeStore): Map<string, Repo> {
  const repos = new Map<string, Repo>()
  for (const repo of runtimeVisibleRepos(store)) {
    if (isRepoOnCatalogHost(repo) && !isFolderRepo(repo)) {
      repos.set(repo.id, repo)
    }
  }
  return repos
}

const CLEANUP_SETTINGS_KEYS = new Set([
  'workspaceCleanupPolicy',
  'deleteAgentTranscriptsWithWorkspace',
  'deleteOrcaChatsWithWorkspace'
])

/** True when a runtime client event may have turned on or changed a workspace cleanup rule. */
export function isWorkspaceCleanupRulesChangeEvent(event: RuntimeClientEvent): boolean {
  return (
    event.type === 'reposChanged' ||
    (event.type === 'settingsChanged' && event.keys.some((key) => CLEANUP_SETTINGS_KEYS.has(key)))
  )
}

/** One entry per rule on in a project this process cleans; a new entry means a rule was turned on or changed. */
export function listEnabledWorkspaceCleanupRules(store: RuntimeStore): Set<string> {
  const settings = store.getSettings()
  const enabled = new Set<string>()
  for (const repo of listWorkspaceCleanupOwnedRepos(store).values()) {
    const { rules } = resolveWorkspaceCleanupPolicy(settings, repo)
    for (const key of WORKSPACE_CLEANUP_RULE_KEYS) {
      if (rules[key].enabled) {
        // keepWhen decides what counts as local work, so loosening it can make a workspace removable.
        enabled.add(`${repo.id}:${key}:${JSON.stringify(rules[key])}:${rules.keepWhen}`)
      }
    }
  }
  return enabled
}

export function enabledChatHistoryCleanupParts(
  settings: Pick<
    GlobalSettings,
    'deleteOrcaChatsWithWorkspace' | 'deleteAgentTranscriptsWithWorkspace'
  >
): ReadonlySet<'orca-chats' | 'transcripts'> {
  return new Set([
    ...(settings.deleteOrcaChatsWithWorkspace === true ? (['orca-chats'] as const) : []),
    ...(settings.deleteAgentTranscriptsWithWorkspace === true ? (['transcripts'] as const) : [])
  ])
}

/** Whether a scheduled run could do anything: some rule or chat-history cleanup is on. */
export function hasWorkspaceCleanupWork(store: RuntimeStore): boolean {
  const settings = store.getSettings()
  if (enabledChatHistoryCleanupParts(settings).size > 0) {
    return true
  }
  // Retained SSH rows cannot be catalog-host repos. WSL moves can hide local rows.
  return withoutWslMovedRepos(store.getRepos()).some(
    (repo) =>
      isRepoOnCatalogHost(repo) &&
      !isFolderRepo(repo) &&
      hasEnabledWorkspaceCleanupRule(resolveWorkspaceCleanupPolicy(settings, repo).rules)
  )
}
