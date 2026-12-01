import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import { readWorkspaceSpaceAnalysisSnapshot } from '../space-analysis/workspace-space-analysis-snapshot'
import {
  hasEnabledGeneralWorkspaceCleanupRule,
  resolveWorkspaceCleanupPolicy,
  WORKSPACE_CLEANUP_RULE_KEYS
} from '../../../shared/workspace-cleanup/workspace-cleanup-policy'
import type { WorkspaceCleanupRun } from '../../../shared/workspace-cleanup/workspace-cleanup-run'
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

/** True when any owned project has at least one general (non-botWorkspaces) cleanup rule turned on. */
export function hasEnabledGeneralWorkspaceCleanupRules(store: RuntimeStore): boolean {
  const settings = store.getSettings()
  for (const repo of listWorkspaceCleanupOwnedRepos(store).values()) {
    const { rules } = resolveWorkspaceCleanupPolicy(settings, repo)
    if (hasEnabledGeneralWorkspaceCleanupRule(rules)) {
      return true
    }
  }
  return false
}

/** Suppresses empty startup/hourly receipts on hosts with only default bot cleanup and no matching work. */
export function shouldRecordWorkspaceCleanupRun(
  store: RuntimeStore,
  run: WorkspaceCleanupRun
): boolean {
  const isScheduled = run.trigger === 'startup' || run.trigger === 'hourly'
  const onlyUnmatched =
    run.counts.removed === 0 &&
    run.counts.archived === 0 &&
    run.counts.failed === 0 &&
    run.rows.every((row) => row.keepCause === 'no-rule-matched')
  return (
    !isScheduled ||
    run.error !== undefined ||
    run.chatHistory !== undefined ||
    !onlyUnmatched ||
    hasEnabledGeneralWorkspaceCleanupRules(store)
  )
}

export async function readWorkspaceCleanupSizes(
  historyDirectory: string
): Promise<Map<string, number>> {
  const analysis = await readWorkspaceSpaceAnalysisSnapshot(historyDirectory)
  const sizes = new Map<string, number>()
  for (const row of analysis?.worktrees ?? []) {
    if (row.status === 'ok') {
      sizes.set(row.worktreeId, row.sizeBytes)
    }
  }
  return sizes
}
