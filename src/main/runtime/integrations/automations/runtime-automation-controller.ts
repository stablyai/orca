import { hostQualifiedRepoSelector } from '../../workspaces/catalog/runtime-repo-selector'
import { parseExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { AutomationService } from '../../../automations/automation-service'
import type {
  Automation,
  AutomationUpdateInput
} from '../../../../shared/automations/automation-definition'
import type {
  AutomationRun,
  AutomationRunStarter
} from '../../../../shared/automations/history/automation-run'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { AutomationRunEvent } from '../../../../shared/automation-event-triggers'
import { AutomationWebhookSaves } from '../../../webhooks/automation-webhook-saves'
import type {
  AutomationListParams,
  AutomationListResult
} from '../../../../shared/automations/ownership/automation-list-scope'
import type {
  AutomationDefinitionVersion,
  AutomationOwnerFenceOperation,
  AutomationOwnerPrecondition,
  AutomationDestination,
  AutomationUpdatePreconditions
} from '../../../../shared/automations/ownership/automation-owner-precondition'
import { assertAutomationDefinitionVersion } from '../../../../shared/automations/ownership/automation-owner-precondition'
import type { EventRunOptions } from '../../../automations/automation-trigger-runs'
import { paginateAutomationRuns } from '../../../../shared/automations/history/automation-run-cursor'
import * as BatchUpdate from './runtime-automation-batch-update'
import type {
  RuntimeAutomationCreateInput,
  RuntimeAutomationUpdateInput
} from './runtime-automation-run-context'
import type { ConnectorRefResolver } from '../../../connector-cloud/connector-ref-resolution'
import type { Bot } from '../../../../shared/bot-types'
import type { TriggerPeopleSearch } from '../../../automations/bot-trigger-people'
import { NO_CLOUD_TRIGGERS } from '../../../automations/bot-trigger-people'
import type { BotChatLookup, RuntimeAutomationTargetResolvers } from './runtime-automation-target'

export class RuntimeAutomationController {
  /** Null until the runtime starts automations. */
  service: AutomationService | null = null
  /** Set once this host can make webhooks. */
  readonly webhooks = new AutomationWebhookSaves()

  /** Whether this host's Orca Cloud binds an event run to its thread; set with the connector. */
  takesThreadReplies: () => boolean = () => false
  /** Looks places up as refs where this host's Orca Cloud takes them; set with the connector. */
  placeRefs: () => ConnectorRefResolver | null = () => null
  /** Who a rule's from= names, where this host's Orca Cloud takes it; set with the connector. */
  triggerPeople: (bot: Bot) => TriggerPeopleSearch | null = () => null
  /** Which rules this host's Orca Cloud takes (CloudTriggers); set with the connector. */
  cloudTriggers = () => NO_CLOUD_TRIGGERS
  /** A bot's chat a run may continue; set with the runtime, which reads its chats. */
  botChat: BotChatLookup = async () => null

  constructor(
    private readonly store: RuntimeStore | null,
    private readonly resolvers: RuntimeAutomationTargetResolvers
  ) {}

  setService(service: AutomationService): void {
    this.service = service
  }

  /** Completed automation run terminals no client used, closed before an update; 0 off-headless. */
  releaseFinishedRunTerminals(): Promise<number> {
    return this.service?.runTerminalRetention?.drain() ?? Promise.resolve(0)
  }

  /** Keep runtime-owned automation work ahead of queued external probes. */
  withExternalProbePriority<T>(run: () => T): T {
    const wrap = this.service?.externalProbePriority
    return wrap ? wrap(run) : run()
  }

  private unavailable(): never {
    throw new Error('runtime_unavailable')
  }

  list(): Automation[] {
    return this.store?.listAutomations ? this.store.listAutomations() : this.unavailable()
  }

  listRuns(automationId?: string) {
    return this.store?.listAutomationRuns
      ? this.store.listAutomationRuns(automationId)
      : this.unavailable()
  }

  listRunsByAutomation(automationIds: readonly string[]) {
    return this.store?.listAutomationRunsByAutomation
      ? this.store.listAutomationRunsByAutomation(automationIds)
      : this.unavailable()
  }

  listRunsPage(automationId?: string, limit?: number, cursor?: string) {
    return this.store?.listAutomationRunsPage
      ? this.store.listAutomationRunsPage(automationId, limit, cursor)
      : paginateAutomationRuns(this.listRuns(automationId), limit, cursor)
  }

  listForScope(params: AutomationListParams = {}): AutomationListResult {
    return this.store?.listAutomationsForScope
      ? this.store.listAutomationsForScope(params)
      : this.unavailable()
  }

  ownerPrecondition(id: string): AutomationOwnerPrecondition | null {
    return this.store?.automationOwnerPrecondition?.(id) ?? null
  }

  show(id: string): Automation {
    const automation = this.list().find((entry) => entry.id === id)
    if (!automation) {
      throw new Error('Automation not found.')
    }
    return automation
  }

  async create(
    input: RuntimeAutomationCreateInput,
    destination?: AutomationDestination,
    /** Runs after the target resolves, right before the write; a throw refuses it (a plugin
     *  creator that lost its approval meanwhile). */
    beforeWrite?: () => void,
    pendingOfferBotId?: string
  ): Promise<Automation> {
    const store = this.store
    if (!store?.createAutomation) {
      throw new Error('runtime_unavailable')
    }
    const [
      {
        assertAutomationBotAtWrite,
        botAutomationAgent,
        botAutomationTarget,
        requireCreatableAutomationBot,
        assertThreadReplies,
        resolveRuntimeAutomationTarget
      },
      { assertAutomationRunContextMatchesTarget },
      { botAutomationCreateRules }
    ] = await Promise.all([
      import('./runtime-automation-target'),
      import('./runtime-automation-run-context'),
      import('./runtime-automation-bot-update')
    ])
    const bot = requireCreatableAutomationBot(store, input, this.webhooks, pendingOfferBotId)
    assertThreadReplies(this.takesThreadReplies, input.bot)
    const target = bot
      ? botAutomationTarget(bot)
      : await resolveRuntimeAutomationTarget(this.resolvers, input)
    beforeWrite?.()
    assertAutomationRunContextMatchesTarget(input.runContext, target.repo)
    if (input.reuseSession && target.workspaceMode !== 'existing') {
      throw new Error('Session reuse requires an existing workspace target.')
    }
    const { on: rules, bot: botTarget } = await botAutomationCreateRules(this, bot, input)
    const chosen = destination ?? input.destination
    return await this.webhooks.save(bot && { botId: bot.id }, rules, async (on, id) => {
      assertAutomationBotAtWrite(store, botTarget, pendingOfferBotId)
      const automation = store.createAutomation!(
        {
          creationKey: input.creationKey,
          name: input.name,
          prompt: input.prompt,
          precheck: input.precheck,
          agentId: bot ? botAutomationAgent(botTarget, bot) : input.agentId,
          extraAgentArgs: input.extraAgentArgs,
          launchSetupPatch: input.launchSetupPatch,
          runContext: input.runContext,
          sourceContext: input.sourceContext,
          ...(botTarget ? { bot: botTarget } : {}),
          ...(on ? { on } : {}),
          ...(input.once ? { once: input.once } : {}),
          projectId: target.projectId,
          workspaceMode: target.workspaceMode,
          workspaceId: target.workspaceId,
          baseBranch: input.baseBranch,
          startDir: input.startDir,
          setupDecision: input.setupDecision,
          setupTrustHash: input.setupTrustHash,
          reuseSession: input.reuseSession,
          timezone: input.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
          timezoneExplicit: input.timezoneExplicit,
          rrule: input.rrule,
          dtstart: input.dtstart,
          enabled: input.enabled,
          missedRunGraceMinutes: input.missedRunGraceMinutes,
          createdBy: input.createdBy
        },
        { destination: chosen, id, resolvedRepo: target.repo ?? undefined }
      )
      await store.flushPendingOrThrowAsync?.({ drainToStableGeneration: false })
      return automation
    })
  }

  async update(
    id: string,
    updates: RuntimeAutomationUpdateInput,
    options?: AutomationUpdatePreconditions
  ): Promise<Automation> {
    const store = this.store
    if (!store?.updateAutomation) {
      throw new Error('runtime_unavailable')
    }
    const updateAutomation = store.updateAutomation.bind(store)
    const current = this.show(id)
    const [
      { copyRuntimeAutomationPatchValues, hasRuntimeAutomationUpdateValue },
      { assertAutomationBotAtWrite, assertThreadReplies, resolveRuntimeAutomationTarget },
      { assertAutomationRunContextMatchesTarget },
      { assertBotPlacesUnchanged },
      { patchBotAutomationUpdate }
    ] = await Promise.all([
      import('./runtime-automation-update-value'),
      import('./runtime-automation-target'),
      import('./runtime-automation-run-context'),
      import('../../../automations/bot-automation-place-refs'),
      import('./runtime-automation-bot-update')
    ])
    const patch: AutomationUpdateInput = {}
    copyRuntimeAutomationPatchValues(updates, patch)
    const targetChanged =
      hasRuntimeAutomationUpdateValue(updates, 'repo') ||
      hasRuntimeAutomationUpdateValue(updates, 'workspace') ||
      hasRuntimeAutomationUpdateValue(updates, 'workspaceMode')
    const botChanged = hasRuntimeAutomationUpdateValue(updates, 'bot')
    if (current.bot ? targetChanged : botChanged) {
      throw new Error('An automation cannot move between a bot and a project.')
    }
    assertThreadReplies(this.takesThreadReplies, updates.bot, current)
    if (current.bot) {
      await patchBotAutomationUpdate(this, store, { ...current, bot: current.bot }, updates, patch)
    }
    let resolvedRepo: Repo | undefined
    if (targetChanged) {
      const target = await resolveRuntimeAutomationTarget(this.resolvers, updates, current)
      resolvedRepo = target.repo ?? undefined
      assertAutomationRunContextMatchesTarget(updates.runContext, target.repo)
      if (patch.reuseSession === true && target.workspaceMode !== 'existing') {
        throw new Error('Session reuse requires an existing workspace target.')
      }
      Object.assign(patch, {
        projectId: target.projectId,
        workspaceMode: target.workspaceMode,
        workspaceId: target.workspaceId,
        ...(target.workspaceMode !== 'existing' ? { reuseSession: false } : {})
      })
    }
    if (
      !targetChanged &&
      hasRuntimeAutomationUpdateValue(updates, 'runContext') &&
      current.projectId
    ) {
      const host = parseExecutionHostId(updates.runContext?.hostId ?? current.runContext?.hostId)
      const repo = await this.resolvers.showRepo(
        hostQualifiedRepoSelector(
          `id:${current.projectId}`,
          host?.kind === 'runtime' ? 'local' : host?.id
        )
      )
      assertAutomationRunContextMatchesTarget(updates.runContext, repo)
    }
    if (!targetChanged && patch.reuseSession && current.workspaceMode !== 'existing') {
      throw new Error('Session reuse requires an existing workspace target.')
    }
    const owner = current.bot ? { botId: current.bot.botId, current } : null
    return await this.webhooks.save(owner, patch.on, async (on) => {
      // Checked with the write, so a pass that read it earlier never overwrites a newer edit.
      assertBotPlacesUnchanged(this.show(id), options?.unchangedSince)
      assertAutomationBotAtWrite(store, updates.bot)
      const automation = updateAutomation(id, on ? { ...patch, on } : patch, {
        ...options,
        resolvedRepo
      })
      await store.flushPendingOrThrowAsync?.({ drainToStableGeneration: false })
      return automation
    })
  }

  /** `update` for many automations with one store write and one flush; moves need `update`. */
  updateMany(entries: readonly BatchUpdate.RuntimeAutomationBatchUpdate[]) {
    return BatchUpdate.updateRuntimeAutomations(this.store, entries)
  }

  private requireService = (): AutomationService => this.service ?? this.unavailable()

  async delete(
    id: string,
    expectedOwner?: AutomationOwnerPrecondition,
    expectedDefinition?: AutomationDefinitionVersion
  ): Promise<{ removed: boolean; id: string }> {
    const deleteAutomation = this.store?.deleteAutomation ?? this.unavailable()
    assertAutomationDefinitionVersion(this.show(id), expectedDefinition)
    deleteAutomation.call(this.store, id, expectedOwner ? { expectedOwner } : undefined)
    await this.store?.flushPendingOrThrowAsync?.({ drainToStableGeneration: false })
    return { removed: true, id }
  }

  async runNow(
    id: string,
    expectedOwner?: AutomationOwnerPrecondition,
    startedBy?: AutomationRunStarter
  ): Promise<AutomationRun> {
    const service = this.requireService()
    const { runAutomationNowFenced } =
      await import('../../../automations/dispatch/refused-manual-run')
    return await runAutomationNowFenced({
      automationId: id,
      service,
      startedBy,
      fence: () => this.assertOwner(id, expectedOwner, 'execute')
    })
  }

  async runForEvent(id: string, event: AutomationRunEvent, gate?: EventRunOptions) {
    return await this.requireService().runForEvent(id, event, gate)
  }

  assertOwner(
    id: string,
    expectedOwner: AutomationOwnerPrecondition | undefined,
    operation: AutomationOwnerFenceOperation
  ): void {
    if (expectedOwner && !this.store?.assertAutomationOwnerFence) {
      throw new Error('runtime_unavailable')
    }
    this.store?.assertAutomationOwnerFence?.({ id, expectedOwner, operation })
  }
}
