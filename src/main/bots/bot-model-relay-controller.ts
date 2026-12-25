import type { AgentSessionTurnCompletion } from '#shared/agent-session/view/agent-session-turn-completion-wire'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { Bot, BotAgent } from '#shared/bot-types'
import type { RelaySlot, RelaySlotSetup } from '#shared/bots/bot-model-relay'
import type { RelayFailureClassification } from '#shared/bots/bot-model-relay-failure'
import type { SyncBotRelayOptions } from './chats/bot-launch-sync'
import { BotModelRelayControllerConfig } from './bot-model-relay-controller-config'
import { BotModelRelayFailover } from './bot-model-relay-controller-failover'
import { BotModelRelayHalt } from './bot-model-relay-controller-halt'
import { appendRelayAuditRow, sendRelayContinuation } from './bot-model-relay-controller-io'
import { BotModelRelayNetwork } from './bot-model-relay-controller-network'
import { BotModelRelayRelay } from './bot-model-relay-controller-relay'
import {
  applyObservedOwnerHomeRun,
  reconcileRelayOverrideWithBot
} from './bot-model-relay-override-state'
import type {
  BotModelRelayControllerDeps,
  RelayContinuationResult,
  RelayControllerCollabHost
} from './bot-model-relay-controller-support'

export type {
  BotModelRelayControllerDeps,
  RelayClaim,
  RelayClaimTerminalEvent,
  RelayContinuationSend
} from './bot-model-relay-controller-support'

export class BotModelRelayController extends BotModelRelayControllerConfig {
  private syncedHost: StructuredAgentSessionHost | null = null
  private readonly failover: BotModelRelayFailover
  private readonly relay: BotModelRelayRelay
  private readonly network: BotModelRelayNetwork
  private readonly halt: BotModelRelayHalt

  constructor(deps: BotModelRelayControllerDeps) {
    super(deps)
    const collabHost: RelayControllerCollabHost = {
      deps: this.deps,
      store: this.store,
      claims: this.claims,
      nextSends: this.nextSends,
      processed: this.processed,
      workingChats: this.workingChats,
      isDisposed: () => this.disposed,
      now: () => this.now(),
      hostNow: () => this.hostNow(),
      botById: (botId) => this.botById(botId),
      botOfSession: (sessionId, host) => this.botOfSession(sessionId, host),
      normalizedState: (bot, state) => this.normalizedState(bot, state),
      effectiveSetup: (bot) => this.effectiveSetup(bot),
      relayConfigured: (bot) => this.relayConfigured(bot),
      userRevision: (botId) => this.userRevision(botId),
      workEpoch: (botId) => this.workEpoch(botId),
      bumpWorkEpoch: (botId) => this.bumpWorkEpoch(botId),
      markDeclined: (sessionId, turnId) => this.markDeclined(sessionId, turnId),
      warn: (message, error) => this.warn(message, error),
      emitChanged: (botId) => this.emitChanged(botId),
      serialize: (botId, operation) => this.serialize(botId, operation),
      turnItemId: (host, sessionId, turnId) => this.turnItemId(host, sessionId, turnId),
      aliasClaim: (sessionId, claim, itemId) => this.aliasClaim(sessionId, claim, itemId),
      abortClaim: (key) => this.abortClaim(key),
      markHaltedClaim: (key) => this.markHaltedClaim(key),
      notifyClaimTerminal: (claim, outcome) => this.notifyClaimTerminal(claim, outcome),
      notifyClaimSettled: () => this.notifyClaimSettled(),
      resolveContinuedClaims: (sessionId, completedTurnId) =>
        this.resolveContinuedClaims(sessionId, completedTurnId),
      pickTarget: (bot, state, fromSlot, now) =>
        this.failover.pickTarget(bot, state, fromSlot, now),
      heldForNetwork: (bot, claim, classification) =>
        this.network.heldForNetwork(bot, claim, classification),
      relayLocked: (botId, sessionId, failedTurnId, classification, at) =>
        this.relay.relayLocked(botId, sessionId, failedTurnId, classification, at),
      allFailedLocked: (botId, sessionId, failedTurnId, fromSlot, classification, at) =>
        this.halt.allFailedLocked(botId, sessionId, failedTurnId, fromSlot, classification, at),
      evaluateSwitchbackLocked: (botId, now) => this.halt.evaluateSwitchbackLocked(botId, now),
      syncActiveSlotChange: (botId, from, to, options) =>
        this.halt.syncActiveSlotChange(botId, from, to, options),
      sendContinuation: (args) => this.sendContinuation(args),
      appendAuditRow: (host, sessionId, clientMessageId, text, tone) =>
        this.appendAuditRow(host, sessionId, clientMessageId, text, tone)
    }
    this.failover = new BotModelRelayFailover(collabHost)
    this.relay = new BotModelRelayRelay(collabHost)
    this.network = new BotModelRelayNetwork(collabHost)
    this.halt = new BotModelRelayHalt(collabHost)
  }

  override dispose(): void {
    this.syncedHost = null
    super.dispose()
  }

  override forget(botId: string): void {
    this.network.forgetBot(botId)
    super.forget(botId)
  }

  protected override attachHost(): void {
    super.attachHost()
    const host = this.hostNow()
    if (!host || this.disposed) {
      if (!host) {
        this.syncedHost = null
      }
      return
    }
    if (this.syncedHost !== host) {
      this.syncedHost = host
      void this.reconcileActiveSlots()
    }
  }

  protected onCompletion(completion: AgentSessionTurnCompletion): void {
    this.failover.onCompletion(completion)
  }

  protected noteWorkingChat(botId: string, sessionId: string): void {
    this.failover.noteWorkingChat(botId, sessionId)
  }

  protected noteTakenOverTurn(sessionId: string, running: boolean): void {
    if (running) {
      this.network.abortWaitingForSession(sessionId)
    }
    this.failover.noteTakenOverTurn(sessionId, running)
  }

  protected evaluateSwitchbackLocked(
    botId: string,
    now: number
  ): Promise<(() => Promise<void>) | void> {
    return this.halt.evaluateSwitchbackLocked(botId, now)
  }

  protected relayLocked(
    botId: string,
    sessionId: string,
    failedTurnId: string,
    classification: RelayFailureClassification,
    at: number
  ): Promise<(() => Promise<void>) | void> {
    return this.relay.relayLocked(botId, sessionId, failedTurnId, classification, at)
  }

  protected allFailedLocked(
    botId: string,
    sessionId: string,
    failedTurnId: string,
    fromSlot: RelaySlot,
    classification: RelayFailureClassification,
    at: number
  ): Promise<void> {
    return this.halt.allFailedLocked(botId, sessionId, failedTurnId, fromSlot, classification, at)
  }

  protected syncActiveSlotChange(
    botId: string,
    from: RelaySlot,
    to: RelaySlot,
    options?: SyncBotRelayOptions
  ): Promise<void> {
    return this.halt.syncActiveSlotChange(botId, from, to, options)
  }

  tick(now = this.now()): Promise<void> {
    return this.halt.tick(now)
  }

  /** Idempotently aligns chats of bots with persisted relay state to their active slot. */
  reconcileActiveSlots(): Promise<void> {
    if (this.disposed || !this.deps.onActiveSlotChanged) {
      return Promise.resolve()
    }
    const tasks: Promise<void>[] = []
    for (const bot of this.deps.bots()) {
      if (!bot.modelRelay) {
        continue
      }
      const persisted = this.store.peek(bot.id)
      const { activeSlot } = this.effectiveSetup(bot)
      if (!persisted && activeSlot === 1) {
        continue
      }
      tasks.push(
        (async () => {
          const syncSlot = await this.serialize(bot.id, async () => {
            if (this.disposed) {
              return null
            }
            const live = this.botById(bot.id)
            if (!live?.modelRelay) {
              return null
            }
            const current = this.store.get(live.id)
            if (current.override) {
              const reconciled = reconcileRelayOverrideWithBot(live, current, this.now())
              if (reconciled !== current) {
                this.store.update(live.id, () => reconciled)
                this.emitChanged(live.id)
              }
            }
            if (this.store.get(live.id).override) {
              return null
            }
            return this.effectiveSetup(live).activeSlot
          })
          if (syncSlot !== null) {
            await this.syncActiveSlotChange(bot.id, syncSlot, syncSlot)
          }
        })().catch((error: unknown) => this.warn('reconciling relay slot on start failed', error))
      )
    }
    return Promise.all(tasks).then(() => undefined)
  }

  /** Syncs relay activeSlot or temporary override from a composer pick in the bot's Home Chat
   *  without writing back to that session. */
  observeOwnerHomeRun(
    botId: string,
    sessionId: string,
    run: { agent: BotAgent; options?: Readonly<Record<string, string>> }
  ): Promise<'matched' | 'override' | 'unmanaged'> {
    if (this.disposed) {
      return Promise.resolve('unmanaged')
    }
    return this.serialize(botId, async () => {
      if (this.disposed) {
        return 'unmanaged'
      }
      await this.store.hydrate()
      const bot = this.botById(botId)
      if (!bot) {
        return 'unmanaged'
      }
      const current = this.store.get(botId)
      const outcome = applyObservedOwnerHomeRun(bot, current, sessionId, run, this.now())
      if (outcome.kind === 'unmanaged') {
        return 'unmanaged'
      }
      if (outcome.nextState !== null) {
        this.bumpUserRevision(botId)
        this.store.update(botId, () => outcome.nextState!)
        this.emitChanged(botId)
      }
      return outcome.kind
    })
  }

  protected sendContinuation(args: {
    bot: Bot
    sessionId: string
    failedTurnId: string
    failedItemId?: string
    target: RelaySlotSetup
    at: number
  }): Promise<RelayContinuationResult> {
    return sendRelayContinuation(this.hostNow(), (msg, err) => this.warn(msg, err), args)
  }

  protected appendAuditRow(
    host: StructuredAgentSessionHost,
    sessionId: string,
    clientMessageId: string,
    text: string,
    tone?: 'warning'
  ): Promise<void> {
    return appendRelayAuditRow(
      host,
      (msg, err) => this.warn(msg, err),
      sessionId,
      clientMessageId,
      text,
      tone
    )
  }
}
