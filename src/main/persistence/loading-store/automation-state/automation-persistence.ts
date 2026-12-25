import type { Repo } from '../../../../shared/repository/repo-types'
import type { HostWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import type {
  Automation,
  AutomationCreateInput,
  AutomationUpdateInput
} from '../../../../shared/automations/automation-definition'
import type {
  AutomationDispatchResult,
  AutomationRun,
  ReadonlyAutomationRun
} from '../../../../shared/automations/history/automation-run'
import type {
  AutomationCapturedHostIssue,
  AutomationChangeSelector,
  AutomationListParams,
  AutomationListResult
} from '../../../../shared/automations/ownership/automation-list-scope'
import type {
  AutomationDestination,
  AutomationOwnerFenceOperation,
  AutomationOwnerPrecondition,
  AutomationUpdatePreconditions
} from '../../../../shared/automations/ownership/automation-owner-precondition'
import type { WorkspaceRunContext } from '../../../../shared/work-items/task-source-context'
import type { AutomationRunEvent } from '../../../../shared/automation-event-triggers'
import { automationRunWorkspaceName } from './automation-run-workspace-display-name'
import { stampLegacyAutomationRunContext as stampLegacyAutomationRunContextOperation } from '../../scheduling-automations/automation-context-migration'
import {
  createAutomation as createAutomationOperation,
  listAutomations as listAutomationsOperation,
  updateAutomation as updateAutomationOperation,
  type AutomationDefinitionOperations
} from '../../scheduling-automations/automation-definition-operations'
import { deleteAutomation as deleteAutomationOperation } from '../../scheduling-automations/automation-definition-removal'
import {
  foldAutomationEvent as foldAutomationEventOperation,
  recordRepeatedAutomationSkip as recordRepeatedAutomationSkipOperation
} from '../../scheduling-automations/automation-run-occurrence-folding'
import { recordMissedAutomationOccurrences as recordMissedAutomationOccurrencesOperation } from '../../scheduling-automations/automation-missed-occurrences'
import { moveAutomationRunChat as moveAutomationRunChatOperation } from '../../scheduling-automations/automation-run-chat-move'
import {
  updateAutomations as updateAutomationsOperation,
  type AutomationBatchUpdate,
  type AutomationBatchUpdateResult
} from '../../scheduling-automations/automation-definition-update'
import {
  createAutomationRun as createAutomationRunOperation,
  listAutomationRuns as listAutomationRunsOperation,
  listRecoveringAutomationIds as listRecoveringAutomationIdsOperation,
  listAutomationRunsByAutomation as listRunsByAutomationOperation,
  listAutomationRunsPage as listAutomationRunsOperationPage,
  snapshotAutomationRunWorkspaceDisplayName as snapshotAutomationRunWorkspaceDisplayNameOperation,
  updateAutomationRun as updateAutomationRunOperation,
  type AutomationRunOperations
} from '../../scheduling-automations/automation-run-operations'
import {
  advanceAutomationNextRun as advanceAutomationNextRunOperation,
  advanceAutomationNextRuns as advanceAutomationNextRunsOperation,
  disableAutomations as disableAutomationsOperation,
  getLatestAutomationOccurrence as getLatestAutomationOccurrenceOperation,
  getAutomationScheduleSpreadMs as getAutomationScheduleSpreadMsOperation
} from '../../scheduling-automations/automation-schedule-operations'
import {
  assertAutomationOwnerFence as assertAutomationOwnerFenceOperation,
  automationCapturedHostIssue as automationCapturedHostIssueOperation,
  automationChangeSelector as automationChangeSelectorOperation,
  automationOwnerPrecondition as automationOwnerPreconditionOperation,
  listAutomationsForScope as listAutomationsForScopeOperation
} from '../../scheduling-automations/automation-owner-projection'

import type { StoreRuntimeState } from '../store-runtime-state'
import type { WriteFlushBarrierOperations } from '../profile-writing/write-flush-barriers'
import type { ProfilePreferences } from '../profile-preferences/profile-preferences'

type AutomationPersistenceRuntime = Pick<
  StoreRuntimeState,
  | 'automationListProjectionCache'
  | 'automationRunsChanges'
  | 'dirtyProfileStateDomains'
  | 'state'
  | 'storageAuthority'
>

const automationPersistenceContext = Symbol('AutomationPersistence')
type AutomationPersistenceContext = {
  runtime: AutomationPersistenceRuntime
  flushBarriers: WriteFlushBarrierOperations
  preferences: ProfilePreferences
}

/** An operation's arguments after the operations it acts through. */
type ArgsAfterOperations<F> = F extends (operations: never, ...rest: infer R) => unknown ? R : never

export class AutomationPersistence {
  readonly [automationPersistenceContext]: AutomationPersistenceContext

  constructor(
    runtime: AutomationPersistenceRuntime,
    flushBarriers: WriteFlushBarrierOperations,
    preferences: ProfilePreferences
  ) {
    this[automationPersistenceContext] = { runtime, flushBarriers, preferences }
  }

  listAutomations(): Automation[] {
    return listAutomationsOperation(this[automationPersistenceContext].runtime.state)
  }

  listAutomationsForScope(params?: AutomationListParams | null): AutomationListResult {
    const runtime = this[automationPersistenceContext].runtime
    const projection = listAutomationsForScopeOperation({
      state: runtime.state,
      storageAuthority: runtime.storageAuthority,
      listAutomations: listAutomationsOperation,
      params,
      cache: runtime.automationListProjectionCache
    })
    runtime.automationListProjectionCache = projection.cache
    return projection.result
  }

  automationOwnerPrecondition(id: string): AutomationOwnerPrecondition | null {
    const runtime = this[automationPersistenceContext].runtime
    return automationOwnerPreconditionOperation(runtime.state, runtime.storageAuthority, id)
  }

  automationChangeSelector(id: string): AutomationChangeSelector | null {
    const runtime = this[automationPersistenceContext].runtime
    return automationChangeSelectorOperation(runtime.state, runtime.storageAuthority, id)
  }

  automationCapturedHostIssue(automation: Automation): AutomationCapturedHostIssue | null {
    const runtime = this[automationPersistenceContext].runtime
    return automationCapturedHostIssueOperation(runtime.state, runtime.storageAuthority, automation)
  }

  assertAutomationOwnerFence(input: {
    id: string
    expectedOwner?: AutomationOwnerPrecondition
    operation: AutomationOwnerFenceOperation
  }): Automation {
    const runtime = this[automationPersistenceContext].runtime
    return assertAutomationOwnerFenceOperation({
      state: runtime.state,
      storageAuthority: runtime.storageAuthority,
      ...input
    })
  }

  listAutomationRuns(automationId?: string): readonly ReadonlyAutomationRun[] {
    return listAutomationRunsOperation(
      this[automationPersistenceContext].runtime.state,
      automationId
    )
  }

  listRecoveringAutomationIds(): Set<string> {
    return listRecoveringAutomationIdsOperation(this[automationPersistenceContext].runtime.state)
  }

  listAutomationRunsByAutomation(
    ids: readonly string[]
  ): Map<string, readonly ReadonlyAutomationRun[]> {
    return listRunsByAutomationOperation(this[automationPersistenceContext].runtime.state, ids)
  }

  listAutomationRunsPage(automationId?: string, limit?: number, cursor?: string) {
    const { state } = this[automationPersistenceContext].runtime
    return listAutomationRunsOperationPage(state, automationId, limit, cursor)
  }

  createAutomation(
    input: AutomationCreateInput,
    options?: { destination?: AutomationDestination; id?: string; resolvedRepo?: Repo }
  ): Automation {
    return createAutomationOperation(getAutomationDefinitionOperations(this), input, options)
  }

  updateAutomation(
    id: string,
    updates: AutomationUpdateInput,
    options?: AutomationUpdatePreconditions & { resolvedRepo?: Repo }
  ): Automation {
    return updateAutomationOperation(getAutomationDefinitionOperations(this), id, updates, options)
  }

  /** `updateAutomation` for many rows with one list write and one flush. */
  updateAutomations(batch: readonly AutomationBatchUpdate[]): AutomationBatchUpdateResult[] {
    return updateAutomationsOperation(getAutomationDefinitionOperations(this), batch)
  }

  stampLegacyAutomationRunContext(automationId: string, runContext: WorkspaceRunContext): boolean {
    return stampLegacyAutomationRunContextOperation(
      getAutomationDefinitionOperations(this),
      automationId,
      runContext
    )
  }

  deleteAutomation(id: string, options?: { expectedOwner?: AutomationOwnerPrecondition }): void {
    deleteAutomationOperation(getAutomationDefinitionOperations(this), id, options)
  }

  createAutomationRun(...args: ArgsAfterOperations<typeof createAutomationRunOperation>) {
    return createAutomationRunOperation(getAutomationRunOperations(this), ...args)
  }

  recordMissedAutomationOccurrences(automation: Automation, before: number): boolean {
    return recordMissedAutomationOccurrencesOperation(
      getAutomationRunOperations(this),
      automation,
      this[automationPersistenceContext].runtime.storageAuthority,
      before
    )
  }

  recordRepeatedAutomationSkip(
    ...args: ArgsAfterOperations<typeof recordRepeatedAutomationSkipOperation>
  ) {
    return recordRepeatedAutomationSkipOperation(getAutomationRunOperations(this), ...args)
  }

  foldAutomationEvent(automationId: string, event: AutomationRunEvent): AutomationRun | null {
    return foldAutomationEventOperation(getAutomationRunOperations(this), automationId, event)
  }

  updateAutomationRun(result: AutomationDispatchResult): AutomationRun {
    return updateAutomationRunOperation(getAutomationRunOperations(this), result)
  }

  moveAutomationRunChat(...args: ArgsAfterOperations<typeof moveAutomationRunChatOperation>) {
    return moveAutomationRunChatOperation(getAutomationRunOperations(this), ...args)
  }

  snapshotAutomationRunWorkspaceDisplayName(
    target: HostWorktreeTarget,
    displayName: string
  ): number {
    return snapshotAutomationRunWorkspaceDisplayNameOperation(
      getAutomationRunOperations(this),
      target,
      displayName
    )
  }

  advanceAutomationNextRun(id: string, now = Date.now()): Automation {
    return advanceAutomationNextRunOperation(
      this[automationPersistenceContext].runtime.state,
      flushDefinitionsOf(this),
      id,
      this[automationPersistenceContext].runtime.storageAuthority,
      now
    )
  }

  advanceAutomationNextRuns(ids: ReadonlySet<string>, now = Date.now()): number {
    return advanceAutomationNextRunsOperation(
      this[automationPersistenceContext].runtime.state,
      flushDefinitionsOf(this),
      ids,
      this[automationPersistenceContext].runtime.storageAuthority,
      now
    )
  }

  disableAutomations(ids: ReadonlySet<string>): number {
    return disableAutomationsOperation(
      this[automationPersistenceContext].runtime.state,
      flushDefinitionsOf(this),
      ids
    )
  }

  getLatestAutomationOccurrence(automation: Automation, now = Date.now()): number | null {
    const { storageAuthority } = this[automationPersistenceContext].runtime
    return getLatestAutomationOccurrenceOperation(automation, storageAuthority, now)
  }

  getAutomationScheduleSpreadMs(automation: Automation, occurrence: number): number {
    const { storageAuthority } = this[automationPersistenceContext].runtime
    return getAutomationScheduleSpreadMsOperation(automation, storageAuthority, occurrence)
  }
}

export function getAutomationDefinitionOperations(
  owner: AutomationPersistence
): AutomationDefinitionOperations {
  const { runtime, preferences } = owner[automationPersistenceContext]
  return {
    state: runtime.state,
    storageAuthority: runtime.storageAuthority,
    flush: flushDefinitionsOf(owner),
    recordCreated: () => preferences.recordFeatureInteraction('automation-created'),
    recordAutomationRunsDelta: (delta, prev, next) =>
      runtime.automationRunsChanges.recordDeltaOrReplace(
        delta,
        prev,
        next,
        runtime.dirtyProfileStateDomains
      )
  }
}

export function getAutomationRunOperations(owner: AutomationPersistence): AutomationRunOperations {
  const { runtime, flushBarriers, preferences } = owner[automationPersistenceContext]
  return {
    storageAuthority: runtime.storageAuthority,
    state: runtime.state,
    flush: (options) => {
      markAutomationDomains(owner, options?.touchedAutomations !== false)
      flushBarriers.flushTracked()
    },
    recordAutomationRunsDelta: (delta, prev, next) =>
      runtime.automationRunsChanges.recordDeltaOrReplace(delta, prev, next),
    recordManualRun: () => preferences.recordFeatureInteraction('automation-run'),
    getWorkspaceDisplayName: (workspaceId) => automationRunWorkspaceName(runtime.state, workspaceId)
  }
}

function markAutomationDomains(owner: AutomationPersistence, touchedAutomations = true): void {
  const dirty = owner[automationPersistenceContext].runtime.dirtyProfileStateDomains
  if (touchedAutomations) {
    dirty?.add('automations')
  }
  dirty?.add('automationRuns')
}

function markAutomationDefinitionDomain(owner: AutomationPersistence): void {
  owner[automationPersistenceContext].runtime.dirtyProfileStateDomains?.add('automations')
}

function flushDefinitionsOf(owner: AutomationPersistence): () => void {
  return () => {
    markAutomationDefinitionDomain(owner)
    owner[automationPersistenceContext].flushBarriers.flushTracked()
  }
}
