import type { WorkspaceCleanupRules } from '../../../../../shared/workspace-cleanup/workspace-cleanup-policy'

function edited<T>(before: T, draft: T, latest: T): T {
  return draft === before ? latest : draft
}

/** Preserve another client's unedited fields while applying this page's draft. */
export function mergeWorkspaceCleanupRuleDraft(
  before: WorkspaceCleanupRules,
  draft: WorkspaceCleanupRules,
  latest: WorkspaceCleanupRules
): WorkspaceCleanupRules {
  return {
    ...latest,
    botWorkspaces: {
      enabled: edited(
        before.botWorkspaces.enabled,
        draft.botWorkspaces.enabled,
        latest.botWorkspaces.enabled
      )
    },
    merged: { enabled: edited(before.merged.enabled, draft.merged.enabled, latest.merged.enabled) },
    unchanged: {
      enabled: edited(before.unchanged.enabled, draft.unchanged.enabled, latest.unchanged.enabled),
      afterDays: edited(
        before.unchanged.afterDays,
        draft.unchanged.afterDays,
        latest.unchanged.afterDays
      )
    },
    inactive: {
      ...latest.inactive,
      enabled: edited(before.inactive.enabled, draft.inactive.enabled, latest.inactive.enabled),
      afterDays: edited(
        before.inactive.afterDays,
        draft.inactive.afterDays,
        latest.inactive.afterDays
      ),
      action: edited(before.inactive.action, draft.inactive.action, latest.inactive.action),
      discardLocalChanges: edited(
        before.inactive.discardLocalChanges === true,
        draft.inactive.discardLocalChanges === true,
        latest.inactive.discardLocalChanges === true
      )
    },
    automationRuns: {
      enabled: edited(
        before.automationRuns.enabled,
        draft.automationRuns.enabled,
        latest.automationRuns.enabled
      )
    },
    orchestrationWorkers: {
      enabled: edited(
        before.orchestrationWorkers.enabled,
        draft.orchestrationWorkers.enabled,
        latest.orchestrationWorkers.enabled
      )
    },
    keepWhen: edited(before.keepWhen, draft.keepWhen, latest.keepWhen)
  }
}
