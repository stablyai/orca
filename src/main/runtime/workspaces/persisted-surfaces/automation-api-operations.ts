import type { AutomationsChangedPayload } from '../../../../shared/remote-runtime/session-graph/runtime-client-events'
import type {
  AutomationOwnerPrecondition,
  AutomationDestination,
  AutomationUpdatePreconditions
} from '../../../../shared/automations/ownership/automation-owner-precondition'
import type { Automation } from '../../../../shared/automations/automation-definition'
import type {
  AutomationRun,
  AutomationRunStarter,
  ReadonlyAutomationRun
} from '../../../../shared/automations/history/automation-run'
import type {
  RuntimeAutomationCreateInput,
  RuntimeAutomationUpdateInput
} from '../../integrations/automations/runtime-automation-run-context'
import {
  automationChangePublications,
  type AutomationChangeSelector,
  type AutomationListResult
} from '../../../../shared/automations/ownership/automation-list-scope'
import type { AutomationService } from '../../../automations/automation-service'
import type { RuntimeAutomationBatchUpdate } from '../../integrations/automations/runtime-automation-batch-update'
import { controlAutomationWorkflowRun } from '../../integrations/automations/runtime-automation-workflow-control'
import type { AutomationBatchUpdateResult } from '../../../persistence/scheduling-automations/automation-definition-update'
import {
  getAutomationQueueStore,
  type AutomationQueueStore
} from '../../../automations/automation-queue-store'
import { getHarnessRunService } from '../../../harness/harness-run-registry'
import type { AutomationQueueStatus } from '../../../../shared/automations/queue/automation-queue-types'
import { TopoRuntimeWithCrewOperations } from './crew-operations'

function requireScheduler(service: AutomationService | null): AutomationService {
  if (!service) {
    throw new Error('runtime_unavailable')
  }
  return service
}

export abstract class TopoRuntimeWithAutomationApiOperations extends TopoRuntimeWithCrewOperations {
  abstract notifyAutomationsChanged(payload?: AutomationsChangedPayload): void

  private readAutomationRuns<T>(
    automationId: string | undefined,
    expectedOwner: AutomationOwnerPrecondition | undefined,
    read: () => T
  ): T {
    if (expectedOwner && !automationId) {
      throw new Error('An expected owner requires an automation id.')
    }
    return this.automation.withExternalProbePriority(() => {
      if (automationId) {
        this.automation.assertOwner(automationId, expectedOwner, 'read')
      }
      return read()
    })
  }

  listAutomationRuns(
    automationId?: string,
    expectedOwner?: AutomationOwnerPrecondition
  ): readonly ReadonlyAutomationRun[] {
    return this.readAutomationRuns(automationId, expectedOwner, () =>
      this.automation.listRuns(automationId)
    )
  }

  /** Bare reads, like the unscoped listAutomationRuns: no owner precondition to fence. */
  listAutomationRunsByAutomation(
    automationIds: readonly string[]
  ): Map<string, readonly ReadonlyAutomationRun[]> {
    return this.automation.withExternalProbePriority(() =>
      this.automation.listRunsByAutomation(automationIds)
    )
  }

  listAutomationRunsPage(
    automationId?: string,
    expectedOwner?: AutomationOwnerPrecondition,
    limit?: number,
    cursor?: string
  ) {
    return this.readAutomationRuns(automationId, expectedOwner, () =>
      this.automation.listRunsPage(automationId, limit, cursor)
    )
  }

  showAutomationRun(
    automationId: string,
    runId: string,
    expectedOwner?: AutomationOwnerPrecondition
  ): AutomationRun {
    const run = this.readAutomationRuns(automationId, expectedOwner, () =>
      this.automation.listRuns(automationId).find((entry) => entry.id === runId)
    )
    if (!run) {
      throw new Error('Automation run not found.')
    }
    return run
  }

  showAutomation(id: string, expectedOwner?: AutomationOwnerPrecondition): Automation {
    const automation = this.automation.show(id)
    this.automation.assertOwner(id, expectedOwner, 'read')
    return automation
  }

  protected automationChangeSelector(id: string): AutomationChangeSelector | null {
    return this.store?.automationChangeSelector?.(id) ?? null
  }

  /** A store that cannot name the affected host degrades to one unscoped authority event. */
  protected publishAutomationDefinitionChange(
    before: AutomationChangeSelector | null,
    after: AutomationChangeSelector | null
  ): void {
    for (const selector of automationChangePublications(before, after)) {
      this.notifyAutomationsChanged({ reason: 'definition', ...(selector ? { selector } : {}) })
    }
  }

  createAutomation(
    input: RuntimeAutomationCreateInput,
    destination?: AutomationDestination,
    beforeWrite?: () => void,
    pendingOfferBotId?: string
  ): Promise<Automation> {
    return this.automation.withExternalProbePriority(() =>
      this.automation
        .create(input, destination, beforeWrite, pendingOfferBotId)
        .then((automation) => {
          const selector = this.automationChangeSelector(automation.id)
          this.publishAutomationDefinitionChange(selector, selector)
          return automation
        })
    )
  }

  updateAutomation(
    id: string,
    updates: RuntimeAutomationUpdateInput,
    options?: AutomationUpdatePreconditions
  ): Promise<Automation> {
    return this.automation.withExternalProbePriority(() => {
      const source = this.automationChangeSelector(id)
      return this.automation.update(id, updates, options).then((automation) => {
        this.publishAutomationDefinitionChange(source, this.automationChangeSelector(automation.id))
        return automation
      })
    })
  }

  /** Many updates with one write, and one change event per affected host instead of per row. */
  updateAutomations(
    entries: readonly RuntimeAutomationBatchUpdate[]
  ): Promise<AutomationBatchUpdateResult[]> {
    return this.automation.withExternalProbePriority(() => {
      const sources = new Map(entries.map(({ id }) => [id, this.automationChangeSelector(id)]))
      return this.automation.updateMany(entries).then((results) => {
        const published = new Set<string>()
        for (const result of results) {
          if (!('automation' in result)) {
            continue
          }
          const before = sources.get(result.id) ?? null
          const after = this.automationChangeSelector(result.automation.id)
          for (const selector of automationChangePublications(before, after)) {
            const key = JSON.stringify(selector ?? null)
            if (!published.has(key)) {
              published.add(key)
              this.notifyAutomationsChanged({
                reason: 'definition',
                ...(selector ? { selector } : {})
              })
            }
          }
        }
        return results
      })
    })
  }

  deleteAutomation(
    id: string,
    expectedOwner?: AutomationOwnerPrecondition
  ): Promise<{ removed: boolean; id: string }> {
    return this.automation.withExternalProbePriority(() => {
      const selector = this.automationChangeSelector(id)
      return this.automation.delete(id, expectedOwner).then(async (result) => {
        this.publishAutomationDefinitionChange(selector, selector)
        await getAutomationQueueStore().forget(id)
        return result
      })
    })
  }

  runAutomationNow(
    id: string,
    expectedOwner?: AutomationOwnerPrecondition,
    startedBy?: AutomationRunStarter
  ): Promise<AutomationRun> {
    return this.automation.withExternalProbePriority(() =>
      this.automation.runNow(id, expectedOwner, startedBy)
    )
  }

  resumeAutomationRun(
    automationId: string,
    runId: string,
    expectedOwner?: AutomationOwnerPrecondition
  ): Promise<AutomationRun> {
    this.showAutomationRun(automationId, runId, expectedOwner)
    return controlAutomationWorkflowRun(this.automation, automationId, expectedOwner, (service) =>
      service.workflow.resume(runId)
    )
  }

  stopAutomationRun(
    automationId: string,
    runId: string,
    expectedOwner?: AutomationOwnerPrecondition
  ): Promise<AutomationRun> {
    this.showAutomationRun(automationId, runId, expectedOwner)
    return controlAutomationWorkflowRun(this.automation, automationId, expectedOwner, (service) =>
      service.workflow.cancel(runId)
    )
  }

  approveAutomationRun(
    automationId: string,
    runId: string,
    choice: string,
    expectedOwner?: AutomationOwnerPrecondition
  ): Promise<AutomationRun> {
    this.showAutomationRun(automationId, runId, expectedOwner)
    return controlAutomationWorkflowRun(this.automation, automationId, expectedOwner, (service) =>
      service.workflow.approve(runId, choice)
    )
  }

  cancelAutomationRun(
    id: string,
    runId: string,
    expectedOwner?: AutomationOwnerPrecondition
  ): Promise<AutomationRun> {
    return this.automation.withExternalProbePriority(async () => {
      // Loaded first, so nothing awaits between the owner check and the write.
      const { cancelAutomationRun } =
        await import('../../../automations/run-history/automation-run-cancel')
      const service = this.automation.service
      if (!service) {
        throw new Error('runtime_unavailable')
      }
      // A cancel starts nothing, so a run whose host was removed can still be cancelled.
      this.automation.assertOwner(id, expectedOwner, 'mutate')
      return cancelAutomationRun(service, id, runId)
    })
  }

  listAutomationsForScope(params = {}): AutomationListResult {
    return this.automation.withExternalProbePriority(() => this.automation.listForScope(params))
  }

  async describeAutomationQueue(id: string): Promise<AutomationQueueStatus> {
    const queue = this.automationQueue(id)
    return await requireScheduler(this.automation.scheduler).work.describeQueue(id, {
      items: await queue.list(id),
      taken: await queue.taken(id)
    })
  }

  /** Throws when this host does not hold the automation, so a queue never outlives its owner. */
  automationQueue(id: string): AutomationQueueStore {
    this.automation.show(id)
    return getAutomationQueueStore()
  }

  async stopAutomationQueueFlow(id: string, flowId: string): Promise<{ stopped: boolean }> {
    this.automation.show(id)
    const run = await requireScheduler(this.automation.scheduler).work.findFlow(id, flowId)
    const harness = getHarnessRunService()
    if (!run || !harness) {
      throw new Error('Flow not found for this automation.')
    }
    harness.stop(run.id)
    return { stopped: true }
  }

  automationOwnerPrecondition(id: string): AutomationOwnerPrecondition | null {
    return this.automation.ownerPrecondition(id)
  }

  setAutomationService(service: AutomationService): void {
    this.automation.setService(service)
  }

  releaseFinishedAutomationRunTerminals(): Promise<number> {
    return this.automation.releaseFinishedRunTerminals()
  }
}
