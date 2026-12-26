import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { Bot } from '#shared/bot-types'
import {
  botModelRelayChain,
  type BotModelRelay,
  type RelaySlot
} from '#shared/bots/bot-model-relay'
import type { BotModelRelayRuntimeState } from '#shared/bots/bot-model-relay-state'
import {
  hasPendingClaimForSession,
  runPrimaryChangedLocked,
  runSetConfigLocked,
  turnCannotAcquireRelayClaim
} from './bot-model-relay-controller-claims'
import { runSwitchSlotLocked, type RelaySwitchHost } from './bot-model-relay-controller-switch'
import {
  relayClaimOpen,
  type RelayClaim,
  type RelayContinuationSend
} from './bot-model-relay-controller-support'
import { BotModelRelayControllerBase } from './bot-model-relay-controller-base'

/** How long a failed turn's readers wait for its claim, then for the relay's decision on it. */
const CLAIM_WAIT_MS = 5_000
const DECISION_WAIT_MS = 60_000
const CLAIM_POLL_MS = 25

export abstract class BotModelRelayControllerConfig extends BotModelRelayControllerBase {
  protected switchHost(): RelaySwitchHost {
    return {
      store: this.store,
      claims: this.claims,
      nextSends: this.nextSends,
      now: () => this.now(),
      hostNow: () => this.hostNow(),
      botById: (botId) => this.botById(botId),
      userRevision: (botId) => this.userRevision(botId),
      bumpUserRevision: (botId) => this.bumpUserRevision(botId),
      emitChanged: (botId) => this.emitChanged(botId),
      turnItemId: (host, sessionId, turnId) => this.turnItemId(host, sessionId, turnId),
      aliasClaim: (sessionId, claim, itemId) => this.aliasClaim(sessionId, claim, itemId),
      notifyClaimTerminal: (claim, outcome) => this.notifyClaimTerminal(claim, outcome),
      notifyClaimSettled: () => this.notifyClaimSettled(),
      evaluateSwitchbackLocked: (botId, now) => this.evaluateSwitchbackLocked(botId, now),
      syncActiveSlotChange: (botId, from, to, options) =>
        this.syncActiveSlotChange(botId, from, to, options),
      sendContinuation: (args) => this.sendContinuation(args),
      appendAuditRow: (host, sessionId, clientMessageId, text, tone) =>
        this.appendAuditRow(host, sessionId, clientMessageId, text, tone)
    }
  }

  /** Called after a bot record edit (primary model/agent) changed. */
  primaryChanged(botId: string): void {
    if (this.disposed) {
      return
    }
    const live = this.botById(botId)
    if (!live?.modelRelay && !this.store.peek(botId)) {
      return
    }
    void (async () => {
      const postSync = await this.serialize(botId, () =>
        runPrimaryChangedLocked(this.switchHost(), botId)
      )
      if (postSync) {
        await postSync()
      }
    })().catch((error: unknown) => this.warn('primary model change handling failed', error))
  }

  /** Applies an edited relay chain (or null to remove it). */
  async setConfig(
    botId: string,
    modelRelay: BotModelRelay | null,
    previousRelay: BotModelRelay | null | undefined
  ): Promise<{ config: BotModelRelay | null; state: BotModelRelayRuntimeState }> {
    const result = await this.serialize(botId, () =>
      runSetConfigLocked(this.switchHost(), botId, modelRelay, previousRelay)
    )
    if (result.syncAction) {
      await result.syncAction()
    }
    return result.output
  }

  async switchSlot(
    botId: string,
    slot: RelaySlot
  ): Promise<{ state: BotModelRelayRuntimeState; bot: Bot }> {
    const settled = await this.serialize(botId, () =>
      runSwitchSlotLocked(this.switchHost(), botId, slot)
    )
    await this.syncActiveSlotChange(
      botId,
      settled.previousSlot,
      slot,
      settled.clearedOverride ? { clearedOverride: settled.clearedOverride } : undefined
    )
    return { state: this.store.get(botId), bot: this.botById(botId) ?? settled.bot }
  }

  /** Called when a bot is deleted: forget state, claims and next sends. */
  forget(botId: string): void {
    const sessions = new Set(
      [...this.claims.values()]
        .filter((claim) => claim.botId === botId)
        .map((claim) => claim.sessionId)
    )
    this.store.forget(botId)
    this.workingChats.delete(botId)
    this.userRevisions.delete(botId)
    this.workEpochs.delete(botId)
    for (const [key, claim] of this.claims) {
      if (claim.botId === botId) {
        this.claims.delete(key)
        this.nextSends.delete(key)
      }
    }
    for (const [key, send] of this.nextSends) {
      if (send.botId === botId || sessions.has(send.sessionId)) {
        this.nextSends.delete(key)
      }
    }
    this.emitChanged(botId)
  }

  // ── watcher protocol ──────────────────────────────────────────────────────

  protected async turnItemId(
    host: StructuredAgentSessionHost,
    sessionId: string,
    requestTurnId: string
  ): Promise<string | undefined> {
    try {
      const reads = await host.journalReads(sessionId)
      const named = await reads.namedTurn(requestTurnId)
      return named.scope?.turnItemId ?? undefined
    } catch {
      return undefined
    }
  }

  protected aliasClaim(sessionId: string, claim: RelayClaim, itemId: string): void {
    if (!itemId || claim.aliases.includes(itemId)) {
      return
    }
    claim.aliases.push(itemId)
    this.claims.set(`${sessionId}:${itemId}`, claim)
  }

  claimForTurn(sessionId: string, turnId: string): RelayClaim | undefined {
    return this.claims.get(`${sessionId}:${turnId}`)
  }

  nextSendForTurn(sessionId: string, turnId: string): RelayContinuationSend | undefined {
    return this.nextSends.get(`${sessionId}:${turnId}`)
  }

  protected abortClaim(key: string): void {
    const claim = this.claims.get(key)
    if (!claim || claim.state === 'aborted') {
      return
    }
    const wasWaitingOrPending = claim.state === 'waiting' || claim.state === 'pending'
    claim.state = 'aborted'
    if (wasWaitingOrPending) {
      this.notifyClaimTerminal(claim, 'aborted')
    } else {
      this.notifyClaimSettled()
    }
  }

  protected markHaltedClaim(key: string): void {
    const claim = this.claims.get(key)
    if (!claim || claim.state === 'halted') {
      return
    }
    const wasWaitingOrPending = claim.state === 'waiting' || claim.state === 'pending'
    claim.state = 'halted'
    if (wasWaitingOrPending) {
      this.notifyClaimTerminal(claim, 'halted')
    } else {
      this.notifyClaimSettled()
    }
  }

  protected relayConfigured(bot: Bot): boolean {
    return bot.modelRelay?.enabled === true && botModelRelayChain(bot).length > 1
  }

  private waitForClaimStep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer)
        this.claimSettledListeners.delete(done)
        resolve()
      }
      const timer = setTimeout(done, ms)
      this.claimSettledListeners.add(done)
    })
  }

  /** Whether another model, or a retry once the network is back, carries a failed turn on. */
  async turnTakenOver(sessionId: string, turnIds: readonly string[]): Promise<boolean> {
    const claimed = () =>
      turnIds.map((id) => this.claimForTurn(sessionId, id)).find((claim) => claim !== undefined)
    const host = this.hostNow()
    const bot = this.botOfSession(sessionId, host)
    const initialClaim = claimed()
    if (initialClaim && initialClaim.state !== 'pending') {
      return relayClaimOpen(initialClaim) || initialClaim.state === 'resolved'
    }
    if (!initialClaim && (!bot || !this.relayConfigured(bot))) {
      return false
    }
    if (
      !initialClaim &&
      !hasPendingClaimForSession(this.claims, sessionId) &&
      (await turnCannotAcquireRelayClaim({
        host,
        sessionId,
        turnIds,
        declined: this.declined,
        hostAttachedAt: this.hostAttachedAt
      }))
    ) {
      return false
    }
    const claimBy = Date.now() + CLAIM_WAIT_MS
    const decideBy = Date.now() + DECISION_WAIT_MS
    while (!this.disposed) {
      const claim = claimed()
      if (claim && claim.state !== 'pending') {
        return relayClaimOpen(claim) || claim.state === 'resolved'
      }
      if (!claim && turnIds.some((id) => this.declined.has(`${sessionId}:${id}`))) {
        return false
      }
      if (Date.now() > (claim ? decideBy : claimBy)) {
        return false
      }
      await this.waitForClaimStep(CLAIM_POLL_MS)
    }
    return false
  }

  isTurnDeferred(sessionId: string, turnId: string): boolean {
    const claim = this.claims.get(`${sessionId}:${turnId}`)
    return claim !== undefined && relayClaimOpen(claim)
  }

  /** Marks a prior failed turn's continuation resolved once a later turn in that chat ends. */
  protected resolveContinuedClaims(sessionId: string, completedTurnId: string): void {
    for (const claim of this.claims.values()) {
      if (
        claim.sessionId === sessionId &&
        claim.state === 'continued' &&
        claim.failedTurnId !== completedTurnId
      ) {
        claim.state = 'resolved'
      }
    }
  }

  // ── events ────────────────────────────────────────────────────────────────

  protected onObserved(sessionId: string, running: boolean): void {
    if (this.disposed) {
      return
    }
    this.noteTakenOverTurn(sessionId, running)
    const host = this.hostNow()
    const bot = host ? this.botOfSession(sessionId, host) : null
    if (!bot) {
      return
    }
    if (!running) {
      const state = this.store.peek(bot.id)
      if (state && state.activeSlot > 1 && state.switchback) {
        void (async () => {
          const syncAction = await this.serialize(bot.id, () =>
            this.evaluateSwitchbackLocked(bot.id, this.now())
          )
          if (syncAction) {
            await syncAction()
          }
        })().catch((error: unknown) => this.warn('switchback evaluation on rest failed', error))
      }
      return
    }
    this.bumpWorkEpoch(bot.id)
    this.noteWorkingChat(bot.id, sessionId)
    const state = this.store.peek(bot.id)
    if (
      !state ||
      state.activeSlot <= 1 ||
      !state.switchback ||
      state.switchback.completedAt === undefined
    ) {
      return
    }
    this.store.update(bot.id, (current) => {
      if (!current.switchback || current.switchback.completedAt === undefined) {
        return current
      }
      return {
        ...current,
        revision: current.revision + 1,
        switchback: { ...current.switchback, completedAt: undefined }
      }
    })
    this.emitChanged(bot.id)
  }
}
