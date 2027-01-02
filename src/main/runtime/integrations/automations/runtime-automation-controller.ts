import type { ConnectorGitHubState } from '#shared/connector-bot-github-contract'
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
  /** The GitHub accounts the app is on now, and what each lets it do; null where the cloud can't say.
   *  Set with the connector. */
  gitHubState = async (): Promise<ConnectorGitHubState | null> => null
  /** A bot's chat a run may continue; set with the runtime, which reads its chats. */
  botChat: BotChatLookup = async () => null
  /** Told which prompts a delete withdrew from a chat; set with the runtime, which owns the rooms. */
  promptsWithdrawn: AutomationDelete.PromptsWithdrawn = async () => {}
  /** One was made, changed or deleted by itself, never many at once or a wait that ended. */
  changed: (before: Automation | null, after: Automation | null) => void = () => {}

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

  /** Read-only history for grouping restart offers without copying and sorting the full run list. */
  getRunsSnapshot() {
    return this.store && !this.store.isAutomationStorageUnverified()
      ? this.store.getAutomationRunsSnapshot()
      : undefined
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
      { defaultAutomationLaunchSetup }
    ] = await Promise.all([
      import('./runtime-automation-target'),
      import('./runtime-automation-bot-update'),
      import('./runtime-automation-default-surface')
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
    const chosen = destination ?? input.destination
    return await this.webhooks.save(bot && { botId: bot.id }, rules, async (on, id) => {
      assertAutomationBotAtWrite(store, botTarget, pendingOfferBotId)
      // Asked right at the write, which then returns the one a first try made.
      const { creationKey } = input
      const isRepeat = !!creationKey && this.list().some((one) => one.creationKey === creationKey)
      const automation = store.createAutomation(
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
      // Before the flush: it stays made if that fails, and a retry only finds it.
      if (!isRepeat) {
        this.changed(null, automation)
      }
      await store.flushPendingOrThrowAsync({ drainToStableGeneration: false })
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
    return await this.webhooks.save(owner, patch.on, async (on) => {
      // Checked with the write, so a pass that read it earlier never overwrites a newer edit.
      const before = this.show(id)
      assertBotPlacesUnchanged(before, options?.unchangedSince)
      assertAutomationBotAtWrite(store, updates.bot)
      const automation = store.updateAutomation(id, on ? { ...patch, on } : patch, {
        ...options,
        resolvedRepo
      })
      this.changed(before, automation)
      await store.flushPendingOrThrowAsync({ drainToStableGeneration: false })
      return automation
    })
  }

  /** `update` for many automations with one store write and one flush; moves need `update`. */
  updateMany(entries: readonly BatchUpdate.RuntimeAutomationBatchUpdate[]) {
    return BatchUpdate.updateRuntimeAutomations(this.store, entries)
  }

  private requireService(): AutomationService {
    return this.service ?? this.unavailable()
  }

  async delete(id: string, expectedOwner?: AutomationOwnerPrecondition) {
    const before = this.show(id)
    return await AutomationDelete.deleteRuntimeAutomation(
      this.store,
      before,
      this.promptsWithdrawn,
      expectedOwner,
      () => this.changed(before, null)
    )
  }

  async withdrawFailedStarts(
    retry: AutomationRun,
    sessionId: string,
    journal?: AutomationDelete.LaneJournal
  ) {
    await AutomationDelete.withdrawFailedStartPrompts(
      retry,
      this.listRuns(retry.automationId),
      this.promptsWithdrawn,
      sessionId,
      journal
    )
  }

  async removeEndedWait(id: string) {
    return await AutomationDelete.removeRuntimeAutomation(this.store, this.show(id))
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
