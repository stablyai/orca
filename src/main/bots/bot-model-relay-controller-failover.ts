import type { AgentSessionTurnCompletion } from '#shared/agent-session/view/agent-session-turn-completion-wire'
import type { Bot } from '#shared/bot-types'
import {
  botModelRelayBackupSetups,
  botModelRelayChain,
  botModelRelaySlotOfRun,
  nextModelRelaySlot,
  type RelaySlot,
  type RelaySlotSetup
} from '#shared/bots/bot-model-relay'
import {
  classifyRelayFailure,
  type RelayFailureClassification
} from '#shared/bots/bot-model-relay-failure'
import {
  relayCooldownsOf,
  relayHaltedActive,
  type BotModelRelayRuntimeState
} from '#shared/bots/bot-model-relay-state'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import {
  readAgentSessionFailureFact,
  type AgentSessionFailureFact
} from '#shared/agent-session/failures/agent-session-failure'
import type { RelayClaim, RelayControllerCollabHost } from './bot-model-relay-controller-support'

function hasManualRelayChain(bot: Bot): boolean {
  return (
    bot.modelRelay?.enabled === false &&
    botModelRelayBackupSetups(bot.modelRelay, true).some((slot) => Boolean(slot.launch?.model))
  )
}

export class BotModelRelayFailover {
  constructor(private readonly host: RelayControllerCollabHost) {}

  noteWorkingChat(botId: string, sessionId: string): void {
    const chats = this.host.workingChats.get(botId) ?? new Set<string>()
    this.host.workingChats.set(botId, chats.add(sessionId))
  }

  /** A stopped turn announces no result, so its chat coming to rest ends the takeover as well. */
  noteTakenOverTurn(sessionId: string, running: boolean): void {
    if (!running) {
      this.host.workingChats.forEach((chats) => chats.delete(sessionId))
    }
    for (const claim of this.host.claims.values()) {
      if (claim.sessionId !== sessionId || claim.state !== 'continued') {
        continue
      }
      if (running) {
        claim.ran = true
      } else if (claim.ran) {
        claim.state = 'resolved'
      }
    }
  }

  onCompletion(completion: AgentSessionTurnCompletion): void {
    if (this.host.isDisposed()) {
      return
    }
    const sessionHost = this.host.hostNow()
    if (!sessionHost) {
      return
    }
    const bot = this.host.botOfSession(completion.sessionId, sessionHost)
    if (!bot) {
      return
    }
    this.host.resolveContinuedClaims(completion.sessionId, completion.turnId)
    const now = this.host.now()
    if (completion.outcome === 'failure') {
      this.onFailedTurn(sessionHost, bot, completion, now)
      return
    }
    this.host.markDeclined(completion.sessionId, completion.turnId)
    if (completion.outcome === 'success' && completion.awaitingUser !== true) {
      this.onTurnSuccess(bot, completion.sessionId, now)
    }
  }

  /** Claims the turn at once, so its watchers wait, then reads why it failed. */
  private onFailedTurn(
    sessionHost: StructuredAgentSessionHost,
    bot: Bot,
    completion: AgentSessionTurnCompletion,
    now: number
  ): void {
    const { sessionId, turnId } = completion
    const key = `${sessionId}:${turnId}`
    if (completion.awaitingUser || this.host.processed.has(key) || this.host.claims.has(key)) {
      if (completion.awaitingUser || (this.host.processed.has(key) && !this.host.claims.has(key))) {
        this.host.markDeclined(sessionId, turnId)
      }
      return
    }
    const autoEnabled = this.host.relayConfigured(bot)
    const manualChain = !autoEnabled && hasManualRelayChain(bot)
    if (!autoEnabled && !manualChain) {
      this.host.markDeclined(sessionId, turnId)
      return
    }
    if (manualChain) {
      this.host.markDeclined(sessionId, turnId)
      void this.onManualFailedTurn(sessionHost, bot, completion).catch((error: unknown) => {
        this.host.warn('manual relay failure recording failed', error)
      })
      return
    }
    const state = this.host.normalizedState(bot, this.host.store.get(bot.id))
    const claim: RelayClaim = {
      botId: bot.id,
      sessionId,
      failedTurnId: turnId,
      fromSlot: state.activeSlot,
      reason: 'provider_unavailable',
      baseRevision: state.revision,
      baseUserRevision: this.host.userRevision(bot.id),
      at: completion.completedAt ?? now,
      state: 'pending',
      aliases: [turnId]
    }
    this.host.claims.set(key, claim)
    void (async () => {
      await this.host.store.hydrate()
      const itemId = await this.host.turnItemId(sessionHost, sessionId, turnId)
      if (itemId) {
        this.host.aliasClaim(sessionId, claim, itemId)
      }
      const classification = classifyRelayFailure({
        fact:
          completion.failure ??
          (await this.readTurnFailure(sessionHost, sessionId, itemId ?? turnId))
      })
      const live = this.host.botById(bot.id)
      if (!classification || !live || this.host.isDisposed()) {
        this.host.abortClaim(key)
        return
      }
      await this.onRelayableFailure(live, claim, classification)
    })().catch((error: unknown) => {
      this.host.abortClaim(key)
      this.host.warn('relay failure handling failed', error)
    })
  }

  /** Records a relayable failure on a manual-only chain so confirming a backup can resume it. */
  private async onManualFailedTurn(
    sessionHost: StructuredAgentSessionHost,
    bot: Bot,
    completion: AgentSessionTurnCompletion
  ): Promise<void> {
    const { sessionId, turnId } = completion
    await this.host.store.hydrate()
    const itemId = await this.host.turnItemId(sessionHost, sessionId, turnId)
    const classification = classifyRelayFailure({
      fact:
        completion.failure ?? (await this.readTurnFailure(sessionHost, sessionId, itemId ?? turnId))
    })
    const live = this.host.botById(bot.id)
    if (!classification || !live || !hasManualRelayChain(live) || this.host.isDisposed()) {
      return
    }
    const state = this.host.normalizedState(live, this.host.store.get(live.id))
    const record = sessionHost.deps.store.getRecord(sessionId)
    const fromSlot = botModelRelaySlotOfRun(live, record, state.activeSlot)
    await this.host.serialize(live.id, async () => {
      const currentBot = this.host.botById(live.id)
      if (!currentBot?.modelRelay || currentBot.modelRelay.enabled) {
        return
      }
      const haltNow = this.host.now()
      this.host.store.update(live.id, (current) => ({
        ...current,
        revision: current.revision + 1,
        halted: {
          at: haltNow,
          fromSlot,
          failures: [
            {
              slot: fromSlot,
              reason: classification.reason,
              ...(classification.detail ? { detail: classification.detail } : {})
            }
          ],
          sessionId,
          turnId,
          reason: classification.reason
        }
      }))
      this.host.emitChanged(live.id)
    })
  }

  /** A turn's completion names no cause; its own failure row in the chat's journal does. */
  private async readTurnFailure(
    sessionHost: StructuredAgentSessionHost,
    sessionId: string,
    turnItemId: string
  ): Promise<AgentSessionFailureFact | null> {
    const reads = await sessionHost.journalReads(sessionId)
    const { items } = await reads.requestFailure('turn', turnItemId)
    for (const { body } of items.toReversed()) {
      if (body.kind === 'status' && body.failure) {
        return readAgentSessionFailureFact(body.failure) ?? null
      }
    }
    return null
  }

  // Automatic account switching goes first without a check here: the host holds a usage-limit or
  // signed-out end while it decides, and announces it only when the chat stays on its account.
  private async onRelayableFailure(
    bot: Bot,
    claim: RelayClaim,
    classification: RelayFailureClassification
  ): Promise<void> {
    const { sessionId, failedTurnId, at } = claim
    const key = `${sessionId}:${failedTurnId}`
    const sessionHost = this.host.hostNow()
    const state = this.host.normalizedState(bot, this.host.store.get(bot.id))
    if (
      !sessionHost ||
      !this.host.relayConfigured(bot) ||
      relayHaltedActive(state, this.host.now())
    ) {
      this.host.abortClaim(key)
      return
    }
    const record = sessionHost.deps.store.getRecord(sessionId)
    claim.fromSlot = botModelRelaySlotOfRun(bot, record, state.activeSlot)
    claim.reason = classification.reason
    claim.baseRevision = state.revision
    if (await this.host.heldForNetwork(bot, claim, classification)) {
      return
    }
    // Always decide failover or exhaustion inside the bot lock against fresh state.
    const postSync = await this.host.serialize(bot.id, () =>
      this.host.relayLocked(bot.id, sessionId, failedTurnId, classification, at)
    )
    if (postSync) {
      await postSync()
    }
  }

  onTurnSuccess(bot: Bot, sessionId: string, now: number): void {
    const state = this.host.store.peek(bot.id)
    if (!state || state.activeSlot <= 1 || !state.switchback) {
      return
    }
    if (state.switchback.sourceSlot !== state.activeSlot) {
      return
    }
    this.host.store.update(bot.id, (current) => {
      if (!current.switchback || current.switchback.completedAt !== undefined) {
        return current
      }
      const sessions = current.switchback.sessions.includes(sessionId)
        ? current.switchback.sessions
        : [...current.switchback.sessions, sessionId].slice(0, 16)
      return {
        ...current,
        revision: current.revision + 1,
        switchback: { ...current.switchback, sessions, completedAt: now }
      }
    })
    this.host.emitChanged(bot.id)
    void (async () => {
      const postSync = await this.host.serialize(bot.id, () =>
        this.host.evaluateSwitchbackLocked(bot.id, now)
      )
      if (postSync) {
        await postSync()
      }
    })().catch((error: unknown) => this.host.warn('switchback evaluation failed', error))
  }

  pickTarget(
    bot: Bot,
    state: BotModelRelayRuntimeState,
    fromSlot: RelaySlot,
    now: number
  ): RelaySlotSetup | null {
    const chain = botModelRelayChain(bot)
    const cooldowns = relayCooldownsOf(state)
    if (state.activeSlot > fromSlot) {
      const active = chain.find((slot) => slot.slot === state.activeSlot)
      if (active && !(cooldowns[active.slot]?.until && cooldowns[active.slot]!.until > now)) {
        return active
      }
    }
    return nextModelRelaySlot(chain, fromSlot, cooldowns, now)
  }
}
