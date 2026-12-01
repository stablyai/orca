import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import {
  hasEnabledGeneralWorkspaceCleanupRule,
  resolveWorkspaceCleanupPolicy,
  WORKSPACE_CLEANUP_RULE_KEYS,
  type WorkspaceCleanupRules
} from '../../../shared/workspace-cleanup/workspace-cleanup-policy'
import { listWorkspaceCleanupOwnedRepos } from './workspace-cleanup-run-evidence'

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

/** True when any owned project has at least one non-bot cleanup rule enabled under `globalRules`. */
export function hasEnabledGeneralWorkspaceCleanupRules(
  store: RuntimeStore,
  globalRules?: WorkspaceCleanupRules
): boolean {
  const settings = globalRules ? { workspaceCleanupPolicy: globalRules } : store.getSettings()
  for (const repo of listWorkspaceCleanupOwnedRepos(store).values()) {
    if (
      hasEnabledGeneralWorkspaceCleanupRule(resolveWorkspaceCleanupPolicy(settings, repo).rules)
    ) {
      return true
    }
  }
  return false
}

/** False on human-only hosts with zero bots, zero bot automations, and no general cleanup rules enabled. */
export function shouldEvaluateWorkspaceCleanupForRules(
  store: RuntimeStore,
  globalRules?: WorkspaceCleanupRules
): boolean {
  return (
    hasEnabledGeneralWorkspaceCleanupRules(store, globalRules) ||
    (store.getBots?.().length ?? 0) > 0 ||
    (store.listAutomations?.() ?? []).some((automation) => automation.bot !== undefined)
  )
}

/** False on human-only hosts with zero bots, zero bot automations, and no general cleanup rules enabled. */
export function shouldEvaluateWorkspaceCleanup(
  store: RuntimeStore,
  enabledRules: ReadonlySet<string>
): boolean {
  return enabledRules.size > 0 && shouldEvaluateWorkspaceCleanupForRules(store)
}
