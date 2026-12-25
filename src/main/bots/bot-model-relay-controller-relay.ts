import {
  MODEL_RELAY_MAX_SWITCHES_PER_TURN,
  MODEL_RELAY_ROLLING_MAX_SWITCHES,
  MODEL_RELAY_ROLLING_WINDOW_MS,
  relayBackoffMs
} from '#shared/bots/bot-model-relay'
import type { RelayFailureClassification } from '#shared/bots/bot-model-relay-failure'
import {
  bumpRelayAttempt,
  pushRelayHistory,
  relayHaltedActive,
  relayRecentSwitchCount,
  withRelayCooldown,
  type RelayCooldown
} from '#shared/bots/bot-model-relay-state'
import { modelRelayReasonText, modelRelayTranslate } from './bot-model-relay-copy'
import {
  modelLabel,
  relayAuditId,
  type RelayControllerCollabHost
} from './bot-model-relay-controller-support'

export class BotModelRelayRelay {
  constructor(private readonly host: RelayControllerCollabHost) {}

  async relayLocked(
    botId: string,
    sessionId: string,
    failedTurnId: string,
    classification: RelayFailureClassification,
    at: number
  ): Promise<void> {
    const key = `${sessionId}:${failedTurnId}`
    const claim = this.host.claims.get(key)
    if (!claim || claim.state !== 'pending') {
      return
    }
    const sessionHost = this.host.hostNow()
    if (!sessionHost) {
      this.host.abortClaim(key)
      return
    }
    const bot = this.host.botById(botId)
    if (!bot?.modelRelay?.enabled) {
      this.host.abortClaim(key)
      return
    }
    let state = this.host.store.get(botId)
    if (state.revision !== claim.baseRevision) {
      this.host.abortClaim(key)
      return
    }
    const now = this.host.now()
    if (relayHaltedActive(state, now)) {
      this.host.abortClaim(key)
      return
    }
    if (
      relayRecentSwitchCount(state, now, MODEL_RELAY_ROLLING_WINDOW_MS) >=
      MODEL_RELAY_ROLLING_MAX_SWITCHES
    ) {
      this.host.markHaltedClaim(key)
      await this.host.allFailedLocked(
        botId,
        sessionId,
        failedTurnId,
        claim.fromSlot,
        classification,
        at
      )
      return
    }
    const resolvedItemId = await this.host.turnItemId(sessionHost, sessionId, failedTurnId)
    if (resolvedItemId) {
      this.host.aliasClaim(sessionId, claim, resolvedItemId)
    }
    const turnsKey = `${sessionId}:${failedTurnId}`
    const switchesThisChain = state.attempts?.[turnsKey]?.count ?? 0
    let currentFrom = claim.fromSlot
    let reason = classification.reason
    let detail = classification.detail
    for (let step = switchesThisChain; step < MODEL_RELAY_MAX_SWITCHES_PER_TURN; step += 1) {
      const target = this.host.pickTarget(bot, state, currentFrom, now)
      if (!target) {
        break
      }
      const failures = (state.cooldowns?.[String(currentFrom)]?.failures ?? 0) + 1
      const cooldown: RelayCooldown = {
        until:
          now +
          relayBackoffMs(
            reason,
            failures,
            step === switchesThisChain ? classification.resetsAt : undefined,
            now
          ),
        at: now,
        reason,
        failures,
        failureTurnId: failedTurnId,
        ...(detail ? { detail } : {})
      }
      let nextState = withRelayCooldown(state, currentFrom, cooldown)
      nextState = bumpRelayAttempt(nextState, turnsKey, now).state
      nextState = {
        ...nextState,
        activeSlot: target.slot,
        since: now,
        revision: nextState.revision + 1,
        halted: undefined,
        override: undefined,
        manual: undefined,
        switchback:
          target.slot > 1
            ? {
                targetSlot: 1,
                sourceSlot: target.slot === 2 ? 2 : 3,
                armedAt: nextState.switchback?.armedAt ?? now,
                sessions: nextState.switchback?.sessions.includes(sessionId)
                  ? nextState.switchback.sessions
                  : [...(nextState.switchback?.sessions ?? []), sessionId].slice(0, 16),
                failedTurnId
              }
            : undefined
      }
      nextState = pushRelayHistory(nextState, {
        at: now,
        from: currentFrom,
        to: target.slot,
        reason,
        actor: 'auto',
        sessionId,
        turnId: failedTurnId,
        ...(detail ? { detail } : {})
      })
      state = this.host.store.update(botId, () => nextState)
      this.host.emitChanged(botId)
      const sent = await this.host.sendContinuation({
        bot,
        sessionId,
        failedTurnId,
        failedItemId: resolvedItemId,
        target,
        at
      })
      if (sent.kind === 'ok') {
        claim.state = 'continued'
        claim.nextSend = sent.send
        for (const alias of claim.aliases) {
          this.host.nextSends.set(`${sessionId}:${alias}`, sent.send)
        }
        this.host.emitChanged(botId)
        await this.host.appendAuditRow(
          sessionHost,
          sessionId,
          relayAuditId('switch', sessionId, failedTurnId, target.slot),
          modelRelayTranslate(
            'switched',
            'Model relay: Model {{from}} failed ({{reason}}). Model {{to}} ({{model}}) took over this chat and continues the task.',
            {
              from: currentFrom,
              to: target.slot,
              reason: modelRelayReasonText(reason),
              model: modelLabel(target)
            }
          ),
          reason === 'switch_failed' ? 'warning' : undefined
        )
        await this.host.syncActiveSlotChange(botId, currentFrom, target.slot)
        return
      }
      // The target could not take over: cool it down and try the next slot.
      const targetFailures = (state.cooldowns?.[String(target.slot)]?.failures ?? 0) + 1
      state = this.host.store.update(botId, (current) => ({
        ...withRelayCooldown(current, target.slot, {
          at: now,
          until: now + relayBackoffMs('switch_failed', targetFailures, undefined, now),
          reason: 'switch_failed',
          failures: targetFailures,
          failureTurnId: failedTurnId,
          detail: sent.detail.slice(0, 200)
        }),
        revision: current.revision + 1
      }))
      this.host.emitChanged(botId)
      currentFrom = target.slot
      reason = 'switch_failed'
      detail = sent.detail
    }
    this.host.markHaltedClaim(key)
    await this.host.allFailedLocked(
      botId,
      sessionId,
      failedTurnId,
      currentFrom,
      { reason, ...(detail ? { detail } : {}) },
      at
    )
  }
}
