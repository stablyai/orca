import type { AutomationsChangedPayload } from '#shared/remote-runtime/session-graph/runtime-client-events'
import type {
  AutomationOwnerPrecondition,
  AutomationDestination,
  AutomationUpdatePreconditions
} from '#shared/automations/ownership/automation-owner-precondition'
import type { Automation } from '#shared/automations/automation-definition'
import type {
  AutomationRun,
  AutomationRunStarter,
  ReadonlyAutomationRun
} from '#shared/automations/history/automation-run'
import type {
  RuntimeAutomationCreateInput,
  RuntimeAutomationUpdateInput
} from './runtime-automation-run-context'
import {
  automationChangePublications,
  type AutomationChangeSelector,
  type AutomationListResult
} from '#shared/automations/ownership/automation-list-scope'
import type { AutomationService } from '../../../automations/automation-service'
import type { AutomationRunRedeliveryOptions } from '../../../automations/run-history/automation-run-redelivery'
import type { MoveRunChat } from '../../../automations/run-history/run-writer'
import type { RuntimeAutomationController } from './runtime-automation-controller'
import type { RuntimeAutomationBatchUpdate } from './runtime-automation-batch-update'
import type { AutomationBatchUpdateResult } from '../../../persistence/scheduling-automations/automation-definition-update'
import type { WebhookHostService } from '../../../webhooks/webhook-host-service'
import { orcaSignInServer } from '../../../bots/hosts/orca-sign-in-server'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { OrcaRuntimeService } from '../../orca-runtime'

/** A desktop scheduler made with the bot subsystems; it holds the IPC's probe lease until then. */
type DeferredAutomationScheduler = Pick<AutomationService, 'externalProbePriority'> & {
  load(): Promise<unknown>
}

export type RuntimeAutomationCommandsHost = {
  controller: RuntimeAutomationController
  store: Pick<RuntimeStore, 'automationChangeSelector' | 'getBots'> | null
  notifyAutomationsChanged(payload: AutomationsChangedPayload): void
  /** A serve or orcad host (runtime-host-part.ts), whose signed-out copy names it. */
  servesWithoutWindow(): boolean
  /** The runtime itself, which a redelivery's posting dependencies are read from. */
  runtime(): OrcaRuntimeService
}

/** The runtime's automation API: probe priority, the deferred scheduler and change events around the controller. */
export class RuntimeAutomationCommands {
  private deferredScheduler: DeferredAutomationScheduler | null = null
  private webhooks: WebhookHostService | null = null

  constructor(private readonly host: RuntimeAutomationCommandsHost) {}

  /** Keep runtime-owned automation work ahead of queued external probes. */
  private withProbePriority<T>(run: () => T): T {
    const deferred = this.host.controller.service ? null : this.deferredScheduler
    const wrap = deferred?.externalProbePriority
    return wrap ? wrap(run) : this.host.controller.withExternalProbePriority(run)
  }

  /** Runs and cancels need the scheduler, so they make one the desktop deferred. */
  private async loadDeferredScheduler(): Promise<void> {
    if (!this.host.controller.service) {
      await this.deferredScheduler?.load()
    }
  }

  private readRuns<T>(
    automationId: string | undefined,
    expectedOwner: AutomationOwnerPrecondition | undefined,
    read: () => T
  ): T {
    if (expectedOwner && !automationId) {
      throw new Error('An expected owner requires an automation id.')
    }
    return this.withProbePriority(() => {
      if (automationId) {
        this.host.controller.assertOwner(automationId, expectedOwner, 'read')
      }
      return read()
    })
  }

  listRuns(
    automationId?: string,
    expectedOwner?: AutomationOwnerPrecondition
  ): readonly ReadonlyAutomationRun[] {
    return this.readRuns(automationId, expectedOwner, () =>
      this.host.controller.listRuns(automationId)
    )
  }

  /** Bare reads, like the unscoped listRuns: no owner precondition to fence. */
  listRunsByAutomation(
    automationIds: readonly string[]
  ): Map<string, readonly ReadonlyAutomationRun[]> {
    return this.withProbePriority(() => this.host.controller.listRunsByAutomation(automationIds))
  }

  listRunsPage(
    automationId?: string,
    expectedOwner?: AutomationOwnerPrecondition,
    limit?: number,
    cursor?: string
  ) {
    return this.readRuns(automationId, expectedOwner, () =>
      this.host.controller.listRunsPage(automationId, limit, cursor)
    )
  }

  showRun(
    automationId: string,
    runId: string,
    expectedOwner?: AutomationOwnerPrecondition
  ): AutomationRun {
    const run = this.readRuns(automationId, expectedOwner, () =>
      this.host.controller.listRuns(automationId).find((entry) => entry.id === runId)
    )
    if (!run) {
      throw new Error('Automation run not found.')
    }
    return run
  }

  show(id: string, expectedOwner?: AutomationOwnerPrecondition): Automation {
    const automation = this.host.controller.show(id)
    this.host.controller.assertOwner(id, expectedOwner, 'read')
    return automation
  }

  private changeSelector(id: string): AutomationChangeSelector | null {
    return this.host.store?.automationChangeSelector(id) ?? null
  }

  /** A store that cannot name the affected host degrades to one unscoped authority event. */
  private publishDefinitionChange(
    before: AutomationChangeSelector | null,
    after: AutomationChangeSelector | null
  ): void {
    for (const selector of automationChangePublications(before, after)) {
      this.host.notifyAutomationsChanged({
        reason: 'definition',
        ...(selector ? { selector } : {})
      })
    }
  }

  create(
    input: RuntimeAutomationCreateInput,
    destination?: AutomationDestination,
    beforeWrite?: () => void,
    pendingOfferBotId?: string
  ): Promise<Automation> {
    return this.withProbePriority(async () => {
      const automation = await this.host.controller.create(
        input,
        destination,
        beforeWrite,
        pendingOfferBotId
      )
      const selector = this.changeSelector(automation.id)
      this.publishDefinitionChange(selector, selector)
      return automation
    })
  }

  update(
    id: string,
    updates: RuntimeAutomationUpdateInput,
    options?: AutomationUpdatePreconditions
  ): Promise<Automation> {
    return this.withProbePriority(() => {
      const source = this.changeSelector(id)
      return this.host.controller.update(id, updates, options).then((automation) => {
        this.publishDefinitionChange(source, this.changeSelector(automation.id))
        return automation
      })
    })
  }

  /** Many updates with one write, and one change event per affected host instead of per row. */
  updateMany(
    entries: readonly RuntimeAutomationBatchUpdate[]
  ): Promise<AutomationBatchUpdateResult[]> {
    return this.withProbePriority(() => {
      const sources = new Map(entries.map(({ id }) => [id, this.changeSelector(id)]))
      return this.host.controller.updateMany(entries).then((results) => {
        const published = new Set<string>()
        for (const result of results) {
          if (!('automation' in result)) {
            continue
          }
          const before = sources.get(result.id) ?? null
          const after = this.changeSelector(result.automation.id)
          for (const selector of automationChangePublications(before, after)) {
            const key = JSON.stringify(selector ?? null)
            if (!published.has(key)) {
              published.add(key)
              this.host.notifyAutomationsChanged({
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

  delete(
    id: string,
    expectedOwner?: AutomationOwnerPrecondition
  ): Promise<{ removed: boolean; id: string }> {
    return this.removeWith(id, () => this.host.controller.delete(id, expectedOwner))
  }

  /** Removes a wait that ended on its own: a Run now of it still queued in its chat goes as before. */
  removeEndedWait(id: string): Promise<{ removed: boolean; id: string }> {
    return this.removeWith(id, () => this.host.controller.removeEndedWait(id))
  }

  private removeWith(
    id: string,
    remove: () => Promise<{ removed: boolean; id: string }>
  ): Promise<{ removed: boolean; id: string }> {
    return this.withProbePriority(() => {
      const selector = this.changeSelector(id)
      return remove().then((result) => {
        this.publishDefinitionChange(selector, selector)
        return result
      })
    })
  }

  runNow(
    id: string,
    expectedOwner?: AutomationOwnerPrecondition,
    startedBy?: AutomationRunStarter
  ): Promise<AutomationRun> {
    return this.withProbePriority(async () => {
      await this.loadDeferredScheduler()
      return this.host.controller.runNow(id, expectedOwner, startedBy)
    })
  }

  rerun(
    id: string,
    runId: string,
    expectedOwner?: AutomationOwnerPrecondition
  ): Promise<AutomationRun> {
    return this.withProbePriority(async () => {
      await this.loadDeferredScheduler()
      const service = this.host.controller.service
      if (!service) {
        throw new Error('runtime_unavailable')
      }
      // Unlike Run now, a removed target adds no row: that would be a run for today.
      this.host.controller.assertOwner(id, expectedOwner, 'execute')
      return service.runNow(id, undefined, runId)
    })
  }

  /** A connector event for a bot automation; null once the automation no longer takes it. */
  runForEvent(...args: Parameters<RuntimeAutomationController['runForEvent']>) {
    return this.withProbePriority(async () => {
      await this.loadDeferredScheduler()
      return this.host.controller.runForEvent(...args)
    })
  }

  cancelRun(
    id: string,
    runId: string,
    expectedOwner?: AutomationOwnerPrecondition
  ): Promise<AutomationRun> {
    return this.withProbePriority(async () => {
      // Loaded first, so nothing awaits between the owner check and the write.
      const { cancelAutomationRun } =
        await import('../../../automations/run-history/automation-run-cancel')
      await this.loadDeferredScheduler()
      const service = this.host.controller.service
      if (!service) {
        throw new Error('runtime_unavailable')
      }
      // A cancel starts nothing, so a run whose host was removed can still be cancelled.
      this.host.controller.assertOwner(id, expectedOwner, 'mutate')
      return cancelAutomationRun(service, id, runId)
    })
  }

  /** Reposts a bot run's recorded result under its original idempotency keys; the agent never reruns. */
  redeliverRun(
    id: string,
    runId: string,
    expectedOwner?: AutomationOwnerPrecondition,
    options?: AutomationRunRedeliveryOptions
  ): Promise<AutomationRun> {
    return this.withProbePriority(async () => {
      const { redeliverAutomationRunResult } =
        await import('../../../automations/run-history/automation-run-redelivery')
      await this.loadDeferredScheduler()
      const service = this.host.controller.service
      if (!service) {
        throw new Error('runtime_unavailable')
      }
      this.host.controller.assertOwner(id, expectedOwner, 'mutate')
      const automation = this.host.controller.show(id)
      const run = this.showRun(id, runId, expectedOwner)
      const botTarget = automation.bot
      const bot = botTarget
        ? this.host.store?.getBots?.().find((entry) => entry.id === botTarget.botId)
        : undefined
      if (!botTarget || !bot) {
        throw new Error('This run has no bot to redeliver its result.')
      }
      return redeliverAutomationRunResult(
        this.host.runtime(),
        service,
        automation,
        run,
        bot,
        options
      )
    })
  }

  moveRunChat(...args: Parameters<MoveRunChat>): Promise<void> {
    return this.host.controller.service?.moveRunChat(...args) ?? Promise.resolve()
  }

  listForScope(params = {}): AutomationListResult {
    return this.withProbePriority(() => this.host.controller.listForScope(params))
  }

  ownerPrecondition(id: string): AutomationOwnerPrecondition | null {
    return this.host.controller.ownerPrecondition(id)
  }

  setService(service: AutomationService): void {
    this.host.controller.setService(service)
  }

  /** The desktop makes its scheduler with the bot subsystems when a profile had none to run. */
  deferService(deferred: DeferredAutomationScheduler): void {
    this.deferredScheduler = deferred
  }

  releaseFinishedRunTerminals(): Promise<number> {
    return this.host.controller.releaseFinishedRunTerminals()
  }

  list(): Automation[] {
    return this.host.controller.list()
  }

  /** This host's webhooks; null in `orca serve` and in builds without cloud auth. */
  getWebhooks(): WebhookHostService | null {
    return this.webhooks
  }

  setWebhooks(webhooks: WebhookHostService | null): void {
    this.webhooks = webhooks
    this.host.controller.webhooks.set(webhooks)
    // A headless server's signed-out save refusal names it and how it signs in.
    this.host.controller.webhooks.signInServer = () => orcaSignInServer(this.host)
  }
}
