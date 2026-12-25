// This host's webhooks: its hooks' lifecycle, its calls' runs, and the reads the card, row and
// `orca webhooks` make. Everything runs here, on the bot's execution host, never on a viewer.
import type { WebhookFilters } from '../../../cloud/packages/connector-contract/src/webhook-matcher'
import {
  automationWebhookTrigger,
  type AutomationEventTrigger,
  type AutomationRunEvent
} from '../../shared/automation-event-triggers'
import type { Automation } from '../../shared/automations/automation-definition'
import type { AutomationRun } from '../../shared/automations/history/automation-run'
import type { Bot } from '../../shared/bot-types'
import type { ConnectorDelivery } from '../../shared/connectors/connector-cloud-contract'
import { hookIdOfRule } from '../../shared/connector-webhook-contract'
import type {
  WebhookCallRow,
  WebhookCallText,
  WebhookCheckResult,
  WebhookKey,
  WebhookSecretParams,
  WebhookSummary
} from '../../shared/rpc-contract/webhooks-params'
import type { EventStartGate } from '../automations/automation-trigger-runs'
import type { ConnectorCloud } from '../connector-cloud/connector-cloud'
import { checkWebhookCalls, webhookCallText } from './webhook-call-inspection'
import { WebhookCallEnds, type WebhookEndReporter } from './webhook-call-ends'
import { WebhookRecoverySweep } from './webhook-recovery-sweep'
import { WebhookCallRuns, type WebhookCallRunsDeps } from './webhook-call-runs'
import {
  webhookCloudCalls,
  webhookReadValue,
  webhookSummary,
  type WebhookCloudCalls
} from './webhook-cloud-routes'
import { WebhookHooks } from './webhook-hooks'
import { webhookNoticeText } from './webhook-notice-text'
import { WebhookHostLedger } from './webhook-host-ledger'
import { orcaCloudNeedsSignIn } from '../../shared/bots/hosts/host-orca-sign-in'
import { switchedWebhookCalls, type LocalWebhookCalls } from './local/local-webhook-routes'
import { LocalWebhookSettlement } from './local/local-webhook-settlement'

type TriggerDelivery = Extract<ConnectorDelivery, { kind: 'trigger' }>

/** What the automation controller asks of webhooks when it saves an automation. */
export type AutomationWebhooks = Pick<
  WebhookHostService,
  'advertised' | 'signedOut' | 'local' | 'settle' | 'saved' | 'abandoned'
>

export type WebhookHostServiceDeps = {
  userDataPath: string
  account: () => string | null
  cloud: () =>
    | (Pick<ConnectorCloud, 'call' | 'cloudFeatures' | 'withConnection'> &
        Partial<Pick<ConnectorCloud, 'status'>>)
    | null
  automations: {
    list: () => readonly Automation[]
    runs: (automationId: string) => readonly AutomationRun[]
    setTriggers: (id: string, on: AutomationEventTrigger[]) => void
    remove: (id: string) => void
  }
  botFolder: (botId: string) => string | null
  /** Every bot's folder on this host, for the call-file sweep. */
  botFolders: () => readonly string[]
  botExists: (botId: string) => boolean
  /** Bots on agents the previous release can't read; their hooks stay out of the ledger file it reads. */
  newerAgentBotIds: () => ReadonlySet<string>
  bot: (botId: string) => Bot | undefined
  /** The bot's "couldn't finish" notification, on this computer and paired phones; never an agent turn. */
  notifyOwner: (
    bot: Bot,
    automation: Pick<Automation, 'name' | 'bot'>,
    notice: { title: string; body: string }
  ) => void
  runForEvent: (
    automationId: string,
    event: AutomationRunEvent,
    gate: EventStartGate
  ) => Promise<AutomationRun | null>
  /** For tests: the routes, instead of the connector's. */
  routes?: WebhookCloudCalls
  /** This host's own routes while local webhooks are on; then they replace Orca Cloud's. */
  local?: () => LocalWebhookCalls | null
}

export class WebhookHostService {
  readonly ledger: WebhookHostLedger
  private readonly ends: WebhookCallEnds
  readonly routes: WebhookCloudCalls
  private readonly settlement = new LocalWebhookSettlement(() => this)
  private readonly hooks: WebhookHooks
  private readonly runs: WebhookCallRuns
  private readonly sweep: WebhookRecoverySweep
  private readonly confirmedListeners = new Set<() => void>()
  private router: WebhookCallRunsDeps['route'] | null = null

  constructor(private readonly deps: WebhookHostServiceDeps) {
    this.ledger = new WebhookHostLedger(
      deps.userDataPath,
      deps.account,
      deps.newerAgentBotIds,
      (callId, change) => this.settlement.settle(callId, change)
    )
    this.ends = new WebhookCallEnds(this.ledger)
    this.routes = switchedWebhookCalls(deps.routes ?? webhookCloudCalls(deps.cloud), deps.local)
    this.hooks = new WebhookHooks({
      ledger: this.ledger,
      cloud: this.routes,
      automations: deps.automations,
      botExists: deps.botExists,
      confirmed: () => {
        for (const listener of this.confirmedListeners) {
          listener()
        }
      }
    })
    this.runs = new WebhookCallRuns({
      ledger: this.ledger,
      cloud: this.routes,
      automations: deps.automations.list,
      runs: deps.automations.runs,
      botFolder: deps.botFolder,
      runForEvent: deps.runForEvent,
      route: (hookId, call) => this.router?.(hookId, call) ?? Promise.resolve(null)
    })
    this.sweep = new WebhookRecoverySweep({
      ledger: this.ledger,
      settleRuns: () => this.runs.sweep(),
      reconcileHooks: () => void this.hooks.reconcile(),
      botFolders: deps.botFolders
    })
  }

  /** A host-level hook's router (Composio's events hook); one at a time. */
  setCallRouter(router: WebhookCallRunsDeps['route'] | null): void {
    this.router = router
  }

  /** One recovery pass now, resolved once done; the sweep timer runs only while something is left to recover. */
  start(): Promise<void> {
    this.ledger.refile()
    this.runs.resume()
    void Promise.all([this.hooks.reconcile(), this.settlement.reconcile()])
    return this.sweep.start()
  }

  stop(): void {
    this.runs.stop()
    this.sweep.stop()
    this.settlement.stop()
  }

  /** Signed out of Orca, so no event, nor a webhook call unless local() takes it, reaches this host's bots. */
  signedOut(): boolean {
    return orcaCloudNeedsSignIn(this.deps.cloud()?.status?.())
  }

  /** Whether this host's Orca Cloud takes webhooks; until a hello says, assume it does and let the mint decide. */
  advertised(): boolean {
    // No connector at all (a build without Orca Cloud): nothing would take a hook's calls.
    const cloud = this.deps.cloud()
    return this.local() || (cloud?.cloudFeatures()?.has('webhooks') ?? Boolean(cloud))
  }

  /** Local webhooks are on: hooks live on this host, and the hello lists none of their rules. */
  local(): boolean {
    return (this.deps.local?.() ?? null) !== null
  }

  /** A hello was answered: drop hooks deleted while this host was away, and say which calls are over. */
  helloAnswered(answer: { webhookTombstones?: string[] }, endsTo: WebhookEndReporter): void {
    this.hooks.dropTombstoned(answer.webhookTombstones ?? [])
    this.ends.reportTo(endsTo)
    if (this.advertised()) {
      void this.hooks.retryNow()
    }
  }

  /** The cloud confirmed a pause, resume or delete, so the hello's rules change. */
  onConfirmed(listener: () => void): void {
    this.confirmedListeners.add(listener)
  }

  /** A paused automation's hook stays in the hello until the cloud confirms the pause. */
  pausing(hookId: string): boolean {
    const hook = this.ledger.hook(hookId)
    return hook !== undefined && hook.state !== 'paused'
  }

  /** Whether the hook's pause, resume or delete is still unconfirmed once this host has tried. */
  async lifecyclePending(hookId: string): Promise<boolean> {
    await this.hooks.reconcile()
    return this.ledger.hook(hookId)?.change !== undefined
  }

  /** A bot was saved or removed; only this can move a hook between the ledger files. */
  botsWritten(): void {
    this.ledger.refile()
    this.changed()
  }

  /** Local webhooks went on or off: the other ledger is active, so its waiting calls go again. */
  modeChanged(): void {
    this.runs.resume()
    void this.settlement.reconcile()
    this.changed()
  }

  /** An automation, run or bot changed. */
  changed(): void {
    void this.hooks.reconcile().then(() => this.sweep.arm())
    this.runs.sweep()
  }

  /** A notice about one of this host's hooks, under the bot's "couldn't finish" switch. */
  notice(delivery: Extract<ConnectorDelivery, { kind: 'webhook_notice' }>): boolean {
    const automation = this.deps.automations.list().find((entry) => {
      const rule = automationWebhookTrigger(entry)
      return (
        rule && hookIdOfRule(rule.id) === delivery.hookId && entry.bot?.botId === delivery.botId
      )
    })
    if (!automation) {
      return false
    }
    const bot = this.deps.bot(delivery.botId)
    if (bot) {
      this.deps.notifyOwner(bot, automation, webhookNoticeText(delivery, automation, bot.name))
    }
    return true
  }

  /** A call Orca Cloud delivered: refused while local webhooks are on, as their ledger can't run it. */
  receiveFromCloud(delivery: TriggerDelivery, event: AutomationRunEvent): boolean {
    return !this.local() && this.receive(delivery, event)
  }

  receive(delivery: TriggerDelivery, event: AutomationRunEvent): boolean {
    const taken = this.runs.receive(delivery, event)
    this.sweep.arm()
    return taken
  }

  // Each of these changes what is left to recover, so the sweep timer follows.
  async settle(...args: Parameters<WebhookHooks['settle']>): ReturnType<WebhookHooks['settle']> {
    try {
      return await this.hooks.settle(...args)
    } finally {
      this.sweep.arm()
    }
  }

  saved(operationId: string | undefined): void {
    this.hooks.saved(operationId)
    this.sweep.arm()
  }

  abandoned(operationId: string): void {
    this.hooks.abandoned(operationId)
    void this.hooks.reconcile().then(() => this.sweep.arm())
  }

  /** The automation that lists the hook here; anything else isn't this host's to read. */
  /** Every automation on this host, as the hooks see them. */
  automations(): readonly Automation[] {
    return this.deps.automations.list()
  }

  automationOf(hookId: string): Automation {
    const automation = this.deps.automations.list().find((entry) => {
      const rule = automationWebhookTrigger(entry)
      return rule !== undefined && hookIdOfRule(rule.id) === hookId
    })
    if (!automation) {
      throw new Error('webhook_not_found')
    }
    return automation
  }

  async list(botId: string): Promise<WebhookSummary[]> {
    const { hooks } = webhookReadValue(await this.routes.list(botId))
    const here = new Map(
      this.deps.automations.list().flatMap((automation) => {
        const rule = automationWebhookTrigger(automation)
        return rule ? [[hookIdOfRule(rule.id), automation] as const] : []
      })
    )
    return hooks.flatMap((hook) => {
      const automation = here.get(hook.hookId)
      return automation ? [webhookSummary(hook, automation)] : []
    })
  }

  async card(hookId: string): Promise<WebhookSummary> {
    const automation = this.automationOf(hookId)
    const account = this.deps.account()
    const hook = webhookReadValue(await this.routes.get(hookId))
    // Local webhooks switched on or off meanwhile: the answer is not the new ledger's hook.
    if (this.deps.account() === account) {
      this.hooks.remember(hook)
    }
    return webhookSummary(hook, automation)
  }

  /** The cloud's verdicts, with what this host did with each call it took. */
  async calls(hookId: string): Promise<WebhookCallRow[]> {
    const automation = this.automationOf(hookId)
    const { calls } = webhookReadValue(await this.routes.calls(hookId))
    return calls.map((row) => {
      if (row.kind !== 'call') {
        return row
      }
      const ours = this.ledger.call(row.callId)
      const state = ours && ours.state !== 'received' ? ours.state : undefined
      const mine = state ? ours : undefined
      const runId = mine?.runId ?? row.runId
      // A routed call's run is in the automation it was routed to.
      const runs = this.deps.automations.runs(ours?.automationId ?? automation.id)
      const runNumber = runId ? runs.find((run) => run.id === runId)?.runNumber : undefined
      return {
        ...row,
        ...(state ? { state } : {}),
        ...(runId ? { runId } : {}),
        ...(runNumber === undefined ? {} : { runNumber }),
        ...(mine?.reason ? { reason: mine.reason } : {})
      }
    })
  }

  /** The key, for Orca's UI alone. */
  async reveal(hookId: string): Promise<WebhookKey> {
    this.automationOf(hookId)
    const hook = webhookReadValue(await this.routes.get(hookId))
    const { key } = webhookReadValue(await this.routes.reveal(hookId, {}))
    return { key, url: `${hook.url}/${key}` }
  }

  /** One call, fenced as the caller's words; for an ignored call, why, as the cloud keeps no body. */
  async callText(hookId: string, callId: string): Promise<WebhookCallText> {
    this.automationOf(hookId)
    return await webhookCallText(this.routes, hookId, callId)
  }

  /** How the filters, or the hook's own, sort the calls the cloud still keeps. */
  async check(hookId: string, filters?: WebhookFilters): Promise<WebhookCheckResult> {
    const rule = automationWebhookTrigger(this.automationOf(hookId))
    return await checkWebhookCalls(this.routes, hookId, filters ?? rule ?? {})
  }

  async sample(hookId: string, operationId: string): Promise<{ callId: string }> {
    this.automationOf(hookId)
    return webhookReadValue(await this.routes.sample(hookId, operationId))
  }

  async rotate(
    hookId: string,
    body: { operationId: string; stopNow: boolean }
  ): Promise<{ cancelledCalls: number }> {
    this.automationOf(hookId)
    return webhookReadValue(await this.routes.rotate(hookId, body))
  }

  async setSecret({ hookId, ...body }: WebhookSecretParams): Promise<{ secret?: string }> {
    this.automationOf(hookId)
    return webhookReadValue(await this.routes.setSecret(hookId, body))
  }
}
