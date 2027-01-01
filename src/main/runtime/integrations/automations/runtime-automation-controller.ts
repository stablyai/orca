import type { BeforeManualRun } from '../../../automations/dispatch/automation-run-place'
import { hostQualifiedRepoSelector } from '../../workspaces/catalog/runtime-repo-selector'
import { parseExecutionHostId } from '#shared/execution-host/execution-host'
import type { AutomationService } from '../../../automations/automation-service'
import type { Automation, AutomationUpdateInput } from '#shared/automations/automation-definition'
import type {
  AutomationRun,
  AutomationRunStarter
} from '#shared/automations/history/automation-run'
import type { Repo } from '#shared/repository/repo-types'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { AutomationRunEvent } from '#shared/automation-event-triggers'
import { AutomationWebhookSaves } from '../../../webhooks/automation-webhook-saves'
import type {
  AutomationListParams,
  AutomationListResult
} from '#shared/automations/ownership/automation-list-scope'
import type {
  AutomationOwnerFenceOperation,
  AutomationOwnerPrecondition,
  AutomationDestination,
  AutomationUpdatePreconditions
} from '#shared/automations/ownership/automation-owner-precondition'
import type { EventRunOptions } from '../../../automations/automation-trigger-runs'
import * as BatchUpdate from './runtime-automation-batch-update'
import * as AutomationDelete from './runtime-automation-delete'
import type {
  RuntimeAutomationCreateInput,
  RuntimeAutomationUpdateInput
} from './runtime-automation-run-context'
import type { ConnectorRefResolver } from '../../../connector-cloud/connector-ref-resolution'
import type { ResultPlaceLookup } from '../../../bots/runs/bot-result-place'
import type { Bot } from '#shared/bot-types'
import {
  automationConsumesExternalInput,
  botHasExternalAutomations
} from '#shared/bots/permissions/bot-external-reach-policy'
import type { LocalTriggerRefLookup } from '../../../local-connectors/message-trigger-refs'
import type { TriggerPeopleSearch } from '../../../automations/bot-trigger-people'
import { NO_CLOUD_TRIGGERS } from '../../../automations/bot-trigger-people'
import type { BotChatLookup, RuntimeAutomationTargetResolvers } from './runtime-automation-target'
import type { AutomationChatSupport } from './runtime-automation-default-surface'

export class RuntimeAutomationController {
  /** Null until the runtime starts automations. */
  service: AutomationService | null = null
  /** Set once this host can make webhooks. */
  readonly webhooks = new AutomationWebhookSaves()

  /** Whether this host's Orca Cloud binds an event run to its thread; set with the connector. */
  takesThreadReplies: () => boolean = () => false
  /** Looks places up as refs where this host's Orca Cloud takes them; set with the connector. */
  placeRefs: () => ConnectorRefResolver | null = () => null
  /** The place a result's channel names, in any of the bot's chat apps; set with the runtime. */
  resultPlaces: ResultPlaceLookup = async (_bot, _askers, _written, inSlack) => inSlack()
  /** Who a rule's from= names, where this host's Orca Cloud takes it; set with the connector. */
  triggerPeople: (bot: Bot) => TriggerPeopleSearch | null = () => null
  /** What rules on this host's own chat apps name; set with the runtime, which runs them. */
  localTriggerRefs: LocalTriggerRefLookup = async (_bot, on) => on
  /** Which rules this host's Orca Cloud takes (CloudTriggers); set with the connector. */
  cloudTriggers = () => NO_CLOUD_TRIGGERS
  /** A bot's chat a run may continue; set with the runtime, which reads its chats. */
  botChat: BotChatLookup = async () => null
  /** Told which prompts a delete withdrew from a chat; set with the runtime, which owns the rooms. */
  promptsWithdrawn: AutomationDelete.PromptsWithdrawn = async () => {}
  /** True when the bot already has an out-of-record external reach source (such as iMessage). */
  botHasOtherExternalReach: (botId: string) => boolean = () => false
  /** Marks a bot's external-automation gain as pending/unreconciled while persistence flushes. */
  onBotExternalAutomationPending: (botId: string, pending: boolean) => void = () => {}
  /** Notifies bot permission policy when a bot gains or loses all enabled external-input automations. */
  onBotExternalAutomationChanged: (
    botId: string,
    transition: 'gained' | 'lost'
  ) => Promise<void> | void = () => {}
  private readonly unreconciledExternalGains = new Set<string>()

  constructor(
    private readonly store: RuntimeStore | null,
    private readonly resolvers: RuntimeAutomationTargetResolvers & {
      supportsAutomationChat?: AutomationChatSupport
    }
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
    return this.store ? this.store.listAutomations() : this.unavailable()
  }

  listRuns(automationId?: string) {
    return this.store ? this.store.listAutomationRuns(automationId) : this.unavailable()
  }

  listRunsByAutomation(automationIds: readonly string[]) {
    return this.store
      ? this.store.listAutomationRunsByAutomation(automationIds)
      : this.unavailable()
  }

  listRunsPage(automationId?: string, limit?: number, cursor?: string) {
    return this.store
      ? this.store.listAutomationRunsPage(automationId, limit, cursor)
      : this.unavailable()
  }

  listForScope(params: AutomationListParams = {}): AutomationListResult {
    return this.store ? this.store.listAutomationsForScope(params) : this.unavailable()
  }

  ownerPrecondition(id: string): AutomationOwnerPrecondition | null {
    return this.store?.automationOwnerPrecondition(id) ?? null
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
    if (!store) {
      throw new Error('runtime_unavailable')
    }
    const [
      { assertAutomationBotAtWrite, botAutomationAgent, resolveAutomationCreateTarget },
      { botAutomationCreateRules },
      { defaultAutomationLaunchSetup },
      { assertBotAutomationCreatePermission }
    ] = await Promise.all([
      import('./runtime-automation-target'),
      import('./runtime-automation-bot-update'),
      import('./runtime-automation-default-surface'),
      import('./runtime-automation-bot-permission')
    ])
    const { bot, target } = await resolveAutomationCreateTarget(
      this,
      store,
      this.resolvers,
      input,
      pendingOfferBotId
    )
    const launch = await defaultAutomationLaunchSetup(store, target, input, this.resolvers)
    beforeWrite?.()
    const { on: rules, bot: botTarget } = await botAutomationCreateRules(this, bot, input)
    if (bot && botTarget) {
      assertBotAutomationCreatePermission(
        store,
        bot,
        botTarget,
        rules,
        {
          launchSetupPatch: launch.launchSetupPatch,
          extraAgentArgs: launch.extraAgentArgs,
          enabled: input.enabled
        },
        this.botHasOtherExternalReach(bot.id)
      )
    }
    const chosen = destination ?? input.destination
    const hadExternalBefore = bot
      ? this.hadReconciledExternalAutomations(bot.id, store.listAutomations())
      : false
    return await this.webhooks.save(bot && { botId: bot.id }, rules, async (on, id) => {
      assertAutomationBotAtWrite(store, botTarget, pendingOfferBotId)
      const introducesExternal =
        bot !== null &&
        !hadExternalBefore &&
        (input.enabled ?? true) &&
        automationConsumesExternalInput({ on })
      if (introducesExternal) {
        this.beginExternalAutomationGain(bot.id)
      }
      let automation: Automation
      try {
        automation = store.createAutomation(
          {
            creationKey: input.creationKey,
            name: input.name,
            prompt: input.prompt,
            precheck: input.precheck,
            agentId: bot ? botAutomationAgent(botTarget, bot) : input.agentId,
            extraAgentArgs: launch.extraAgentArgs,
            launchSetupPatch: launch.launchSetupPatch,
            runContext: input.runContext,
            sourceContext: input.sourceContext,
            ...(botTarget ? { bot: botTarget } : {}),
            ...(on ? { on } : {}),
            ...(input.once ? { once: input.once } : {}),
            projectId: target.projectId,
            workspaceMode: target.workspaceMode,
            workspaceId: target.workspaceId,
            baseBranch: input.baseBranch,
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
        await store.flushPendingOrThrowAsync({ drainToStableGeneration: false })
      } catch (error) {
        if (bot && !botHasExternalAutomations(bot.id, store.listAutomations())) {
          this.clearExternalAutomationGain(bot.id)
        }
        throw error
      }
      if (
        bot &&
        (!hadExternalBefore || this.unreconciledExternalGains.has(bot.id)) &&
        botHasExternalAutomations(bot.id, store.listAutomations())
      ) {
        await this.onBotExternalAutomationChanged(bot.id, 'gained')
        this.clearExternalAutomationGain(bot.id)
      }
      return automation
    })
  }

  async update(
    id: string,
    updates: RuntimeAutomationUpdateInput,
    options?: AutomationUpdatePreconditions
  ): Promise<Automation> {
    const store = this.store
    if (!store) {
      throw new Error('runtime_unavailable')
    }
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
    assertThreadReplies(this.takesThreadReplies, updates.bot, updates.on ?? current.on, current)
    if (current.bot) {
      await patchBotAutomationUpdate(this, store, { ...current, bot: current.bot }, updates, patch)
    } else if (patch.agentId !== undefined) {
      const { isTuiAgent } = await import('#shared/agent-launch/catalog/tui-agent-config')
      if (!isTuiAgent(patch.agentId)) {
        throw new Error('Custom ACP agents are currently supported only on bot automations.')
      }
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
    const affectedBotIds = new Set<string>([
      ...(current.bot ? [current.bot.botId] : []),
      ...(patch.bot ? [patch.bot.botId] : [])
    ])
    const hadExternalByBot = new Map(
      [...affectedBotIds].map((botId) => [
        botId,
        this.hadReconciledExternalAutomations(botId, store.listAutomations())
      ])
    )
    return await this.webhooks.save(owner, patch.on, async (on) => {
      // Checked with the write, so a pass that read it earlier never overwrites a newer edit.
      assertBotPlacesUnchanged(this.show(id), options?.unchangedSince)
      assertAutomationBotAtWrite(store, updates.bot)
      const nextBotId = patch.bot?.botId ?? current.bot?.botId
      const nextEnabled = patch.enabled ?? current.enabled
      const nextOn = on ?? patch.on ?? current.on
      if (
        nextBotId &&
        hadExternalByBot.get(nextBotId) === false &&
        nextEnabled &&
        automationConsumesExternalInput({ on: nextOn })
      ) {
        this.beginExternalAutomationGain(nextBotId)
      }
      let automation: Automation
      try {
        automation = store.updateAutomation(id, on ? { ...patch, on } : patch, {
          ...options,
          resolvedRepo
        })
        await store.flushPendingOrThrowAsync({ drainToStableGeneration: false })
      } catch (error) {
        if (nextBotId && !botHasExternalAutomations(nextBotId, store.listAutomations())) {
          this.clearExternalAutomationGain(nextBotId)
        }
        throw error
      }
      await this.notifyExternalAutomationChanges(store, hadExternalByBot)
      return automation
    })
  }

  /** `update` for many automations with one store write and one flush; moves need `update`. */
  async updateMany(entries: readonly BatchUpdate.RuntimeAutomationBatchUpdate[]) {
    const store = this.store
    const hadExternalByBot = this.snapshotBotExternalAutomations(store, entries)
    for (const [botId, hadBefore] of hadExternalByBot) {
      if (!hadBefore) {
        this.beginExternalAutomationGain(botId)
      }
    }
    let results: Awaited<ReturnType<typeof BatchUpdate.updateRuntimeAutomations>>
    try {
      results = await BatchUpdate.updateRuntimeAutomations(store, entries)
    } catch (error) {
      this.clearUnreconciledIfAbsent(store, hadExternalByBot)
      throw error
    }
    if (store && results.some((result) => 'automation' in result)) {
      await this.notifyExternalAutomationChanges(store, hadExternalByBot)
    } else {
      this.clearUnreconciledIfAbsent(store, hadExternalByBot)
    }
    return results
  }

  private clearUnreconciledIfAbsent(
    store: RuntimeStore | null,
    hadExternalByBot: ReadonlyMap<string, boolean>
  ): void {
    if (!store) {
      return
    }
    const current = store.listAutomations()
    for (const [botId, hadBefore] of hadExternalByBot) {
      if (!hadBefore && !botHasExternalAutomations(botId, current)) {
        this.clearExternalAutomationGain(botId)
      }
    }
  }

  private snapshotBotExternalAutomations(
    store: RuntimeStore | null,
    entries: readonly BatchUpdate.RuntimeAutomationBatchUpdate[]
  ): Map<string, boolean> {
    const hadExternalByBot = new Map<string, boolean>()
    if (!store || entries.length === 0) {
      return hadExternalByBot
    }
    const ids = new Set(entries.map((entry) => entry.id))
    const automations = store.listAutomations()
    for (const automation of automations) {
      const botId = automation.bot?.botId
      if (botId && ids.has(automation.id) && !hadExternalByBot.has(botId)) {
        hadExternalByBot.set(botId, this.hadReconciledExternalAutomations(botId, automations))
      }
    }
    return hadExternalByBot
  }

  private hadReconciledExternalAutomations(
    botId: string,
    automations: readonly Automation[]
  ): boolean {
    return (
      botHasExternalAutomations(botId, automations) && !this.unreconciledExternalGains.has(botId)
    )
  }

  private beginExternalAutomationGain(botId: string): void {
    this.unreconciledExternalGains.add(botId)
    this.onBotExternalAutomationPending(botId, true)
  }

  private clearExternalAutomationGain(botId: string): void {
    this.unreconciledExternalGains.delete(botId)
    this.onBotExternalAutomationPending(botId, false)
  }

  private requireService(): AutomationService {
    return this.service ?? this.unavailable()
  }

  async delete(id: string, expectedOwner?: AutomationOwnerPrecondition) {
    const existing = this.show(id)
    const botId = existing.bot?.botId
    const hadExternal =
      botId && this.store ? botHasExternalAutomations(botId, this.store.listAutomations()) : false
    const result = await AutomationDelete.deleteRuntimeAutomation(
      this.store,
      existing,
      this.promptsWithdrawn,
      expectedOwner
    )
    if (botId && this.store && !botHasExternalAutomations(botId, this.store.listAutomations())) {
      this.clearExternalAutomationGain(botId)
      if (hadExternal) {
        await this.onBotExternalAutomationChanged(botId, 'lost')
      }
    }
    return result
  }

  async removeEndedWait(id: string) {
    const existing = this.show(id)
    const botId = existing.bot?.botId
    const hadExternal =
      botId && this.store ? botHasExternalAutomations(botId, this.store.listAutomations()) : false
    const result = await AutomationDelete.removeRuntimeAutomation(this.store, existing)
    if (botId && this.store && !botHasExternalAutomations(botId, this.store.listAutomations())) {
      this.clearExternalAutomationGain(botId)
      if (hadExternal) {
        await this.onBotExternalAutomationChanged(botId, 'lost')
      }
    }
    return result
  }

  private async notifyExternalAutomationChanges(
    store: RuntimeStore,
    hadExternalByBot: ReadonlyMap<string, boolean>
  ): Promise<void> {
    if (hadExternalByBot.size === 0) {
      return
    }
    const automations = store.listAutomations()
    for (const [botId, hadBefore] of hadExternalByBot) {
      const hasAfter = botHasExternalAutomations(botId, automations)
      if ((!hadBefore || this.unreconciledExternalGains.has(botId)) && hasAfter) {
        await this.onBotExternalAutomationChanged(botId, 'gained')
        this.clearExternalAutomationGain(botId)
      } else if (!hasAfter) {
        this.clearExternalAutomationGain(botId)
        if (hadBefore) {
          await this.onBotExternalAutomationChanged(botId, 'lost')
        }
      }
    }
  }

  async runNow(
    id: string,
    expectedOwner?: AutomationOwnerPrecondition,
    startedBy?: AutomationRunStarter,
    beforeRun?: BeforeManualRun
  ): Promise<AutomationRun> {
    const service = this.requireService()
    await beforeRun?.(service.manualRunPlaces(id))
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
    if (!this.store) {
      if (expectedOwner) {
        throw new Error('runtime_unavailable')
      }
      return
    }
    this.store.assertAutomationOwnerFence({ id, expectedOwner, operation })
  }
}
