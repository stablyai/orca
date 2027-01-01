import { waitRuns } from '#shared/automation-once'
import {
  isFinalAutomationRunStatus,
  type AutomationRun,
  type EndedWaitRunSnapshot
} from '#shared/automations/history/automation-run'
import { pruneAutomationRuns } from '#shared/automations/history/automation-run-retention'
import { invalidateLocalWorktreeMetadataPruneInputsForOwners } from '../../workspaces/catalog/local-worktree-metadata-prune-gate'
import {
  assertAutomationOwnerFence,
  type AutomationOwnerPrecondition
} from '#shared/automations/ownership/automation-owner-precondition'
import type { Automation } from '#shared/automations/automation-definition'
import type { PersistedState } from '#shared/orca-profiles/persisted-state-types'
import { hasDuplicateAutomationRunIds } from '../loading-store/automation-state/automation-runs-change-tracker'
import { automationProjectionContext } from './automation-owner-projection'
import type { AutomationDefinitionOperations } from './automation-definition-operations'

export type DeleteAutomationOptions = {
  expectedOwner?: AutomationOwnerPrecondition
  /** Keep final wait runs with a snapshot when a one-time wait ends on its own. */
  keepEndedWaitRuns?: boolean
}

function retainEndedWaitRunsOnDelete(
  operations: AutomationDefinitionOperations,
  automation: Automation,
  previousRuns: AutomationRun[] | undefined,
  releasedOwners: (string | null | undefined)[]
): void {
  const botId = automation.bot?.botId
  const botName = botId
    ? operations.state.bots?.find((entry) => entry.id === botId)?.name
    : undefined
  const endedWait: EndedWaitRunSnapshot = {
    name: automation.name,
    ...(botId ? { botId } : {}),
    ...(botName ? { botName } : {}),
    endedAt: Date.now()
  }
  const previous = previousRuns ?? []
  const keepableIds = new Set(
    waitRuns(
      automation,
      previous.filter(
        (entry) => entry.automationId === automation.id && isFinalAutomationRunStatus(entry.status)
      )
    ).map((entry) => entry.id)
  )
  const candidateRuns: AutomationRun[] = []
  const stampedRuns: AutomationRun[] = []
  for (const entry of previous) {
    if (entry.automationId !== automation.id) {
      candidateRuns.push(entry)
    } else if (keepableIds.has(entry.id)) {
      const stamped: AutomationRun = { ...entry, endedWait }
      stampedRuns.push(stamped)
      candidateRuns.push(stamped)
    } else if (!isFinalAutomationRunStatus(entry.status)) {
      releasedOwners.push(entry.workspaceId)
    }
  }
  const keptRuns = pruneAutomationRuns(candidateRuns)
  operations.state.automationRuns = keptRuns
  if (hasDuplicateAutomationRunIds(previous)) {
    operations.recordAutomationRunsDelta?.(null, previousRuns, keptRuns)
    return
  }
  const keptIds = new Set(keptRuns.map((entry) => entry.id))
  const deletes = previous.filter((entry) => !keptIds.has(entry.id)).map((entry) => entry.id)
  const updates = stampedRuns.filter((run) => keptIds.has(run.id))
  operations.recordAutomationRunsDelta?.(
    {
      ...(deletes.length > 0 ? { deletes } : {}),
      ...(updates.length > 0 ? { updates } : {})
    },
    previousRuns,
    keptRuns
  )
}

export function deleteAutomation(
  operations: AutomationDefinitionOperations,
  id: string,
  options?: DeleteAutomationOptions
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
  // Mirrors addNonSessionWorkspaceOwners: only these claims pinned metadata.
  const releasedOwners: (string | null | undefined)[] =
    automation?.enabled && automation.workspaceMode === 'existing' ? [automation.workspaceId] : []

  if (options?.keepEndedWaitRuns && automation) {
    retainEndedWaitRunsOnDelete(operations, automation, previousRuns, releasedOwners)
    invalidateLocalWorktreeMetadataPruneInputsForOwners(releasedOwners, 'automation-deleted')
    operations.flush()
    return
  }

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
      if (!isFinalAutomationRunStatus(entry.status)) {
        releasedOwners.push(entry.workspaceId)
      }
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
  invalidateLocalWorktreeMetadataPruneInputsForOwners(releasedOwners, 'automation-deleted')
  operations.flush()
}

/** Drops kept ended-wait runs belonging to a deleted bot; returns true when any were removed. */
export function removeEndedWaitRunsForBot(
  state: PersistedState,
  recordAutomationRunsDelta: AutomationDefinitionOperations['recordAutomationRunsDelta'],
  botId: string
): boolean {
  const previousRuns = state.automationRuns
  if (!previousRuns?.length) {
    return false
  }
  const keptRuns = previousRuns.filter((entry) => entry.endedWait?.botId !== botId)
  if (keptRuns.length === previousRuns.length) {
    return false
  }
  state.automationRuns = keptRuns
  const deletes = previousRuns
    .filter((entry) => entry.endedWait?.botId === botId)
    .map((entry) => entry.id)
  recordAutomationRunsDelta?.(
    hasDuplicateAutomationRunIds(previousRuns) ? null : { deletes },
    previousRuns,
    keptRuns
  )
  return true
}
