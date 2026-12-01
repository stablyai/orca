import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import { invalidateLocalWorktreeMetadataPruneInputs } from '../../workspaces/catalog/local-worktree-metadata-prune-gate'
import {
  assertAutomationOwnerFence,
  type AutomationOwnerPrecondition
} from '../../../shared/automations/ownership/automation-owner-precondition'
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
    } else {
      keptRuns.push(entry)
    }
  }
  operations.state.automationRuns = keptRuns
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
  invalidateLocalWorktreeMetadataPruneInputs()
  operations.flush()
}
