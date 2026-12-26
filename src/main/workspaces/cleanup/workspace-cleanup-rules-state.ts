// Which cleanup rules are on, without loading the runner, its Git evidence or chat-history sweeps.
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import type { RuntimeClientEvent } from '../../../shared/remote-runtime/session-graph/runtime-client-events'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { runtimeVisibleRepos } from '../../runtime/workspaces/catalog/runtime-visible-catalog'
import { isFolderRepo } from '../../../shared/repository/repo-kind'
import type { Repo } from '../../../shared/repository/repo-types'
import { isRepoOnCatalogHost } from '../../../shared/execution-host/execution-host'
import {
  resolveWorkspaceCleanupPolicy,
  WORKSPACE_CLEANUP_RULE_KEYS
} from '../../../shared/workspace-cleanup/workspace-cleanup-policy'
import { deleteIdleOrcaChatsAfterDays } from '../../../shared/settings/workspace-chat-history-settings'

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
  'deleteOrcaChatsWithWorkspace',
  'deleteIdleOrcaChatsAfterDays'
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
    | 'deleteOrcaChatsWithWorkspace'
    | 'deleteAgentTranscriptsWithWorkspace'
    | 'deleteIdleOrcaChatsAfterDays'
  >
): ReadonlySet<'orca-chats' | 'transcripts' | `idle-orca-chats:${number}`> {
  const idleDays = deleteIdleOrcaChatsAfterDays(settings)
  return new Set([
    ...(settings.deleteOrcaChatsWithWorkspace === true ? (['orca-chats'] as const) : []),
    ...(settings.deleteAgentTranscriptsWithWorkspace === true ? (['transcripts'] as const) : []),
    ...(idleDays > 0 ? ([`idle-orca-chats:${idleDays}`] as const) : [])
  ])
}

export function isOrcaChatCleanupEnabled(
  settings: Pick<GlobalSettings, 'deleteOrcaChatsWithWorkspace' | 'deleteIdleOrcaChatsAfterDays'>
): boolean {
  return (
    settings.deleteOrcaChatsWithWorkspace === true || deleteIdleOrcaChatsAfterDays(settings) > 0
  )
}

/** Whether a scheduled run could do anything: some rule or chat-history cleanup is on. */
export function hasWorkspaceCleanupWork(store: RuntimeStore): boolean {
  return (
    enabledChatHistoryCleanupParts(store.getSettings()).size > 0 ||
    listEnabledWorkspaceCleanupRules(store).size > 0
  )
}
