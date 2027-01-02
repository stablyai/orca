import {
  isFinalAutomationRunStatus,
  type AutomationRun
} from '#shared/automations/history/automation-run'
import { invalidateLocalWorktreeMetadataPruneInputsForOwners } from '../../workspaces/catalog/local-worktree-metadata-prune-gate'
import {
  assertAutomationOwnerFence,
  type AutomationOwnerPrecondition
} from '#shared/automations/ownership/automation-owner-precondition'
import { automationProjectionContext } from './automation-owner-projection'
import type { AutomationDefinitionOperations } from './automation-definition-operations'

export function deleteAutomation(
  operations: AutomationDefinitionOperations,
  id: string,
  options?: { expectedOwner?: AutomationOwnerPrecondition }
): void {
  const automation = (operations.state.automations ?? []).find((entry) => entry.id === id)
  if (automation) {
    assertAutomationOwnerFence({
      automation,
      expectedOwner: options?.expectedOwner,
      operation: 'mutate',
      context: automationProjectionContext(operations.state, operations.storageAuthority, false)
    })
  }
  operations.state.automations = (operations.state.automations ?? []).filter(
    (entry) => entry.id !== id
  )
  const previousRuns = operations.state.automationRuns
  const keptRuns: AutomationRun[] = []
  // Mirrors addNonSessionWorkspaceOwners: only these claims pinned metadata.
  const releasedOwners: (string | null | undefined)[] =
    automation?.enabled && automation.workspaceMode === 'existing' ? [automation.workspaceId] : []
  const removedIds: string[] = []
  const removedIdSet = new Set<string>()
  let duplicateRemovedId = false
  for (const entry of previousRuns ?? []) {
    if (entry.automationId === id) {
      if (removedIdSet.has(entry.id)) {
        duplicateRemovedId = true
      }
      removedIdSet.add(entry.id)
      removedIds.push(entry.id)
      if (!isFinalAutomationRunStatus(entry.status)) {
        releasedOwners.push(entry.workspaceId)
      }
    } else {
      keptRuns.push(entry)
    }
  }
  operations.state.automationRuns = keptRuns
  const archives = operations.state.automationRunArchives
  if (archives?.some((entry) => entry.automationId === id)) {
    operations.state.automationRunArchives = archives.filter((entry) => entry.automationId !== id)
  }
  const sharedWithKept =
    removedIds.length > 0 &&
    !duplicateRemovedId &&
    keptRuns.some((entry) => removedIdSet.has(entry.id))
  operations.recordAutomationRunsDelta?.(
    removedIds.length === 0
      ? {}
      : !duplicateRemovedId && !sharedWithKept
        ? { deletes: removedIds }
        : null,
    previousRuns,
    keptRuns
  )
  // Removing definitions and unfinished runs releases their workspace claims (#17775).
  invalidateLocalWorktreeMetadataPruneInputsForOwners(releasedOwners, 'automation-deleted')
  operations.flush()
}
