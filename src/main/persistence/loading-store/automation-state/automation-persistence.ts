import type { Repo } from '#shared/repository/repo-types'
import { summarizeAutomationWeek } from '#shared/automations/history/automation-weekly-usage'
import type { HostWorktreeTarget } from '#shared/worktree/host-qualified-identity'
import type {
  Automation,
  AutomationCreateInput,
  AutomationUpdateInput
} from '#shared/automations/automation-definition'
import type {
  AutomationDispatchResult,
  AutomationRun,
  ReadonlyAutomationRun
} from '#shared/automations/history/automation-run'
import type {
  AutomationCapturedHostIssue,
  AutomationChangeSelector,
  AutomationListParams,
  AutomationListResult
} from '#shared/automations/ownership/automation-list-scope'
import type {
  AutomationDestination,
  AutomationOwnerFenceOperation,
  AutomationOwnerPrecondition,
  AutomationUpdatePreconditions
} from '#shared/automations/ownership/automation-owner-precondition'
import type { WorkspaceRunContext } from '#shared/work-items/task-source-context'
import { getWorktreePathBasenameFromId } from '#shared/worktree/id'
import {
  normalizeAutomationRunWorkspaceDisplayName,
  stampLegacyAutomationRunContext as stampLegacyAutomationRunContextOperation
} from '../../scheduling-automations/automation-context-migration'
import {
  createAutomation as createAutomationOperation,
  listAutomations as listAutomationsOperation,
  updateAutomation as updateAutomationOperation,
  type AutomationDefinitionOperations
} from '../../scheduling-automations/automation-definition-operations'
import { deleteAutomation as deleteAutomationOperation } from '../../scheduling-automations/automation-definition-removal'
import { foldAutomationEvent as foldAutomationEventOperation } from '../../scheduling-automations/automation-run-occurrence-folding'
import { moveAutomationRunChat as moveAutomationRunChatOperation } from '../../scheduling-automations/automation-run-chat-move'
import {
  updateAutomations as updateAutomationsOperation,
  type AutomationBatchUpdate,
  type AutomationBatchUpdateResult
} from '../../scheduling-automations/automation-definition-update'
import {
  createAutomationRun as createAutomationRunOperation,
  listAutomationRuns as listAutomationRunsOperation,
  listAutomationRunsByAutomation as listRunsByAutomationOperation,
  listAutomationRunsPage as listAutomationRunsOperationPage,
  recordRepeatedAutomationSkip as recordRepeatedAutomationSkipOperation,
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
  'automationList' | 'automationRunsChanges' | 'changes' | 'state' | 'storageAuthority'
>

/** An operation's arguments after the operations it acts through. */
type ArgsAfterOperations<F> = F extends (operations: never, ...rest: infer R) => unknown ? R : never

export class AutomationPersistence {
  constructor(
    private readonly runtime: AutomationPersistenceRuntime,
    private readonly flushBarriers: WriteFlushBarrierOperations,
    private readonly preferences: ProfilePreferences
  ) {}

  listAutomations(): Automation[] {
    return listAutomationsOperation(this.runtime.state)
  }

  listAutomationsForScope(params?: AutomationListParams | null): AutomationListResult {
    const { runtime } = this
    const listed = runtime.automationList.read((cache) =>
      listAutomationsForScopeOperation({
        state: runtime.state,
        storageAuthority: runtime.storageAuthority,
        listAutomations: listAutomationsOperation,
        params,
        cache
      })
    )
    // The week changes even when the cached list has not been invalidated by a write.
    if (!params?.includeWeeklyUsage) {
      return listed
    }
    const now = Date.now()
    const runs = Map.groupBy(runtime.state.automationRuns, (run) => run.automationId)
    const archives = new Map(
      runtime.state.automationRunArchives?.map((row) => [row.automationId, row])
    )
    return {
      ...listed,
      items: listed.items.map((item) => ({
        ...item,
        weeklyUsage: summarizeAutomationWeek(
          runs.get(item.automationId) ?? [],
          archives.get(item.automationId),
          now
        )
      }))
    }
  }

  automationOwnerPrecondition(id: string): AutomationOwnerPrecondition | null {
    const { runtime } = this
    return automationOwnerPreconditionOperation(runtime.state, runtime.storageAuthority, id)
  }

  automationChangeSelector(id: string): AutomationChangeSelector | null {
    const { runtime } = this
    return automationChangeSelectorOperation(runtime.state, runtime.storageAuthority, id)
  }

  automationCapturedHostIssue(automation: Automation): AutomationCapturedHostIssue | null {
    const { runtime } = this
    return automationCapturedHostIssueOperation(runtime.state, runtime.storageAuthority, automation)
  }

  assertAutomationOwnerFence(input: {
    id: string
    expectedOwner?: AutomationOwnerPrecondition
    operation: AutomationOwnerFenceOperation
  }): Automation {
    const { runtime } = this
    return assertAutomationOwnerFenceOperation({
      state: runtime.state,
      storageAuthority: runtime.storageAuthority,
      ...input
    })
  }

  /** Unsorted internal view. Run writes replace the array, so identity tracks history changes. */
  getAutomationRunsSnapshot(): readonly ReadonlyAutomationRun[] {
    return this.runtime.state.automationRuns
  }

  isAutomationStorageUnverified(): boolean {
    return this.runtime.automationRunsChanges.isLoadUnverified()
  }

  listAutomationRuns(automationId?: string): readonly ReadonlyAutomationRun[] {
    return listAutomationRunsOperation(this.runtime.state, automationId)
  }

  listAutomationRunsByAutomation(
    ids: readonly string[]
  ): Map<string, readonly ReadonlyAutomationRun[]> {
    return listRunsByAutomationOperation(this.runtime.state, ids)
  }

  listAutomationRunsPage(automationId?: string, limit?: number, cursor?: string) {
    const { state } = this.runtime
    return listAutomationRunsOperationPage(state, automationId, limit, cursor)
  }

  createAutomation(
    input: AutomationCreateInput,
    options?: { destination?: AutomationDestination; id?: string; resolvedRepo?: Repo }
  ): Automation {
    return createAutomationOperation(this.getAutomationDefinitionOperations(), input, options)
  }

  updateAutomation(
    id: string,
    updates: AutomationUpdateInput,
    options?: AutomationUpdatePreconditions & { resolvedRepo?: Repo }
  ): Automation {
    return updateAutomationOperation(this.getAutomationDefinitionOperations(), id, updates, options)
  }

  /** `updateAutomation` for many rows with one list write and one flush. */
  updateAutomations(batch: readonly AutomationBatchUpdate[]): AutomationBatchUpdateResult[] {
    return updateAutomationsOperation(this.getAutomationDefinitionOperations(), batch)
  }

  stampLegacyAutomationRunContext(automationId: string, runContext: WorkspaceRunContext): boolean {
    return stampLegacyAutomationRunContextOperation(
      this.getAutomationDefinitionOperations(),
      automationId,
      runContext
    )
  }

  deleteAutomation(id: string, options?: { expectedOwner?: AutomationOwnerPrecondition }): void {
    deleteAutomationOperation(this.getAutomationDefinitionOperations(), id, options)
  }

  createAutomationRun(...args: ArgsAfterOperations<typeof createAutomationRunOperation>) {
    return createAutomationRunOperation(this.getAutomationRunOperations(), ...args)
  }

  recordRepeatedAutomationSkip(
    ...args: ArgsAfterOperations<typeof recordRepeatedAutomationSkipOperation>
  ) {
    return recordRepeatedAutomationSkipOperation(this.getAutomationRunOperations(), ...args)
  }

  foldAutomationEvent(
    ...args: ArgsAfterOperations<typeof foldAutomationEventOperation>
  ): AutomationRun | null {
    return foldAutomationEventOperation(this.getAutomationRunOperations(), ...args)
  }

  updateAutomationRun(result: AutomationDispatchResult): AutomationRun {
    return updateAutomationRunOperation(this.getAutomationRunOperations(), result)
  }

  moveAutomationRunChat(...args: ArgsAfterOperations<typeof moveAutomationRunChatOperation>) {
    return moveAutomationRunChatOperation(this.getAutomationRunOperations(), ...args)
  }

  snapshotAutomationRunWorkspaceDisplayName(
    target: HostWorktreeTarget,
    displayName: string
  ): number {
    return snapshotAutomationRunWorkspaceDisplayNameOperation(
      this.getAutomationRunOperations(),
      target,
      displayName
    )
  }

  advanceAutomationNextRun(id: string, now = Date.now()): Automation {
    return advanceAutomationNextRunOperation(
      this.runtime.state,
      () => this.flushDefinitions(),
      id,
      this.runtime.storageAuthority,
      now
    )
  }

  advanceAutomationNextRuns(ids: ReadonlySet<string>, now = Date.now()): number {
    return advanceAutomationNextRunsOperation(
      this.runtime.state,
      () => this.flushDefinitions(),
      ids,
      this.runtime.storageAuthority,
      now
    )
  }

  disableAutomations(ids: ReadonlySet<string>): number {
    return disableAutomationsOperation(this.runtime.state, () => this.flushDefinitions(), ids)
  }

  getLatestAutomationOccurrence(automation: Automation, now = Date.now()): number | null {
    const { storageAuthority } = this.runtime
    return getLatestAutomationOccurrenceOperation(automation, storageAuthority, now)
  }

  getAutomationScheduleSpreadMs(automation: Automation, occurrence: number): number {
    const { storageAuthority } = this.runtime
    return getAutomationScheduleSpreadMsOperation(automation, storageAuthority, occurrence)
  }

  private getAutomationDefinitionOperations(): AutomationDefinitionOperations {
    const { runtime, preferences } = this
    const archives = runtime.state.automationRunArchives
    return {
      state: runtime.state,
      storageAuthority: runtime.storageAuthority,
      flush: () => {
        if (runtime.state.automationRunArchives !== archives) {
          runtime.changes.markDomains('automationRunArchives')
        }
        this.flushDefinitions()
      },
      recordCreated: () => preferences.recordFeatureInteraction('automation-created'),
      recordAutomationRunsDelta: (delta, prev, next) =>
        runtime.automationRunsChanges.recordDeltaOrReplace(delta, prev, next, () =>
          runtime.changes.markDomains('automationRuns')
        )
    }
  }

  private getAutomationRunOperations(): AutomationRunOperations {
    const { runtime, flushBarriers, preferences } = this
    const archives = runtime.state.automationRunArchives
    return {
      state: runtime.state,
      flush: (options) => {
        if (runtime.state.automationRunArchives !== archives) {
          runtime.changes.markDomains('automationRunArchives')
        }
        this.markAutomationDomains(options?.touchedAutomations !== false)
        flushBarriers.flushTracked()
      },
      recordAutomationRunsDelta: (delta, prev, next) =>
        runtime.automationRunsChanges.recordDeltaOrReplace(delta, prev, next),
      recordManualRun: () => preferences.recordFeatureInteraction('automation-run'),
      getWorkspaceDisplayName: (workspaceId) =>
        this.getAutomationRunWorkspaceDisplayName(workspaceId)
    }
  }

  private getAutomationRunWorkspaceDisplayName(
    workspaceId: string | null | undefined
  ): string | null {
    if (!workspaceId) {
      return null
    }
    return normalizeAutomationRunWorkspaceDisplayName(
      this.runtime.state.worktreeMeta[workspaceId]?.displayName ??
        getWorktreePathBasenameFromId(workspaceId)
    )
  }

  private markAutomationDomains(touchedAutomations: boolean): void {
    const { changes } = this.runtime
    if (touchedAutomations) {
      changes.markDomains('automations')
    }
    changes.markDomains('automationRuns')
  }

  private flushDefinitions(): void {
    this.runtime.changes.markDomains('automations')
    this.flushBarriers.flushTracked()
  }
}
