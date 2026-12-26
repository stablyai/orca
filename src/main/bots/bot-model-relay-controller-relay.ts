import {
  MODEL_RELAY_MAX_SWITCHES_PER_TURN,
  MODEL_RELAY_ROLLING_MAX_SWITCHES,
  MODEL_RELAY_ROLLING_WINDOW_MS,
  relayBackoffMs,
  type RelayFailureReason,
  type RelaySlot,
  type RelaySlotSetup
} from '#shared/bots/bot-model-relay'
import type { RelayFailureClassification } from '#shared/bots/bot-model-relay-failure'
import {
  bumpRelayAttempt,
  pushRelayHistory,
  relayHaltedActive,
  relayRecentSwitchCount,
  withRelayCooldown,
  type BotModelRelayRuntimeState,
  type RelayCooldown
} from '#shared/bots/bot-model-relay-state'
import { modelRelayReasonText, modelRelayTranslate } from './bot-model-relay-copy'
import {
  modelLabel,
  relayAuditId,
  type RelayControllerCollabHost
} from './bot-model-relay-controller-support'

function applyInitialSlotCooldown(args: {
  state: BotModelRelayRuntimeState
  currentFrom: RelaySlot
  targetSlot: RelaySlot
  isFirstStep: boolean
  alreadyCooled: boolean
  reason: RelayFailureReason
  detail: string | undefined
  resetsAt: number | undefined
  failedTurnId: string
  now: number
}): { state: BotModelRelayRuntimeState; cooled: boolean } {
  const {
    state,
    currentFrom,
    targetSlot,
    isFirstStep,
    alreadyCooled,
    reason,
    detail,
    resetsAt,
    failedTurnId,
    now
  } = args
  const existing = state.cooldowns?.[String(currentFrom)]
  const reusingActive =
    isFirstStep && state.activeSlot === targetSlot && existing !== undefined && existing.until > now
  if (reusingActive || alreadyCooled) {
    return { state, cooled: alreadyCooled }
  }
  const failures = (existing?.failures ?? 0) + 1
  const cooldown: RelayCooldown = {
    until: now + relayBackoffMs(reason, failures, isFirstStep ? resetsAt : undefined, now),
    at: now,
    reason,
    failures,
    failureTurnId: failedTurnId,
    ...(detail ? { detail } : {})
  }
  return { state: withRelayCooldown(state, currentFrom, cooldown), cooled: true }
}

function buildSwitchedState(args: {
  base: BotModelRelayRuntimeState
  turnsKey: string
  sessionId: string
  failedTurnId: string
  currentFrom: RelaySlot
  target: RelaySlotSetup
  reason: RelayFailureReason
  detail: string | undefined
  now: number
}): BotModelRelayRuntimeState {
  const { base, turnsKey, sessionId, failedTurnId, currentFrom, target, reason, detail, now } = args
  const bumped = bumpRelayAttempt(base, turnsKey, now).state
  const existingSessions = bumped.switchback?.sessions ?? []
  const sessions = existingSessions.includes(sessionId)
    ? existingSessions
    : [...existingSessions, sessionId].slice(0, 16)
  const next: BotModelRelayRuntimeState = {
    ...bumped,
    activeSlot: target.slot,
    since: bumped.activeSlot === target.slot ? bumped.since : now,
    revision: bumped.revision + 1,
    halted: undefined,
    override: undefined,
    manual: undefined,
    switchback:
      target.slot > 1
        ? {
            targetSlot: 1,
            sourceSlot: target.slot === 2 ? 2 : 3,
            armedAt: bumped.switchback?.armedAt ?? now,
            sessions,
            failedTurnId
          }
        : undefined
  }
  return pushRelayHistory(next, {
    at: now,
    from: currentFrom,
    to: target.slot,
    reason,
    actor: 'auto',
    sessionId,
    turnId: failedTurnId,
    ...(detail ? { detail } : {})
  })
}

export class BotModelRelayRelay {
  constructor(private readonly host: RelayControllerCollabHost) {}

  async relayLocked(
    botId: string,
    sessionId: string,
    failedTurnId: string,
    classification: RelayFailureClassification,
    at: number
  ): Promise<(() => Promise<void>) | void> {
    const key = `${sessionId}:${failedTurnId}`
    const claim = this.host.claims.get(key)
    if (!claim || claim.state !== 'pending') {
      return
    }
    const sessionHost = this.host.hostNow()
    const bot = this.host.botById(botId)
    if (
      !sessionHost ||
      !bot?.modelRelay?.enabled ||
      this.host.userRevision(botId) !== claim.baseUserRevision
    ) {
      this.host.abortClaim(key)
      return
    }
    let state = this.host.normalizedState(bot, this.host.store.get(botId))
    const now = this.host.now()
    if (relayHaltedActive(state, now)) {
      this.host.abortClaim(key)
      return
    }
    if (
      relayRecentSwitchCount(state, now, MODEL_RELAY_ROLLING_WINDOW_MS) >=
      MODEL_RELAY_ROLLING_MAX_SWITCHES
    ) {
      this.host.processed.add(key)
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
    let cooledInitial = false
    for (let step = switchesThisChain; step < MODEL_RELAY_MAX_SWITCHES_PER_TURN; step += 1) {
      const target = this.host.pickTarget(bot, state, currentFrom, now)
      if (!target) {
        break
      }
      const sent = await this.host.sendContinuation({
        bot,
        sessionId,
        failedTurnId,
        failedItemId: resolvedItemId,
        target,
        at
      })
      if (sent.kind === 'superseded') {
        this.host.abortClaim(key)
        return
      }
      const cooled = applyInitialSlotCooldown({
        state,
        currentFrom,
        targetSlot: target.slot,
        isFirstStep: step === switchesThisChain,
        alreadyCooled: cooledInitial,
        reason,
        detail,
        resetsAt: classification.resetsAt,
        failedTurnId,
        now
      })
      cooledInitial = cooled.cooled
      if (sent.kind === 'ok') {
        const nextState = buildSwitchedState({
          base: cooled.state,
          turnsKey,
          sessionId,
          failedTurnId,
          currentFrom,
          target,
          reason,
          detail,
          now
        })
        state = this.host.store.update(botId, () => nextState)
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
        claim.state = 'continued'
        claim.nextSend = sent.send
        for (const alias of claim.aliases) {
          this.host.nextSends.set(`${sessionId}:${alias}`, sent.send)
        }
        this.host.notifyClaimSettled()
        this.host.emitChanged(botId)
        const fromSlotForSync = currentFrom
        const toSlotForSync = target.slot
        return () => this.host.syncActiveSlotChange(botId, fromSlotForSync, toSlotForSync)
      }
      const targetFailures = (cooled.state.cooldowns?.[String(target.slot)]?.failures ?? 0) + 1
      const failedState = withRelayCooldown(
        bumpRelayAttempt(cooled.state, turnsKey, now).state,
        target.slot,
        {
          at: now,
          until: now + relayBackoffMs('switch_failed', targetFailures, undefined, now),
          reason: 'switch_failed',
          failures: targetFailures,
          failureTurnId: failedTurnId,
          detail: sent.detail.slice(0, 200)
        }
      )
      state = this.host.store.update(botId, () => ({
        ...failedState,
        revision: failedState.revision + 1
      }))
      this.host.emitChanged(botId)
      currentFrom = target.slot
      reason = 'switch_failed'
      detail = sent.detail
      cooledInitial = true
    }
    this.host.processed.add(key)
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
