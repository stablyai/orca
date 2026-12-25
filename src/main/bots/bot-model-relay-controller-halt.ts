import {
  botModelRelayChain,
  botModelRelayPrimarySetup,
  relayBackoffMs,
  type RelaySlot
} from '#shared/bots/bot-model-relay'
import type { RelayFailureClassification } from '#shared/bots/bot-model-relay-failure'
import {
  clearRelayCooldown,
  pushRelayHistory,
  relaySwitchbackReady,
  withRelayCooldown,
  type BotModelRelayRuntimeState,
  type RelayCooldown,
  type RelayFailureEntry
} from '#shared/bots/bot-model-relay-state'
import type { SyncBotRelayOptions } from './chats/bot-launch-sync'
import { modelRelayFailureSummary, modelRelayTranslate } from './bot-model-relay-copy'
import {
  modelLabel,
  relayAuditId,
  relayClaimOpen,
  type RelayControllerCollabHost
} from './bot-model-relay-controller-support'

export class BotModelRelayHalt {
  constructor(private readonly host: RelayControllerCollabHost) {}

  async allFailedLocked(
    botId: string,
    sessionId: string,
    failedTurnId: string,
    fromSlot: RelaySlot,
    classification: RelayFailureClassification,
    _at: number
  ): Promise<void> {
    const bot = this.host.botById(botId)
    if (!bot) {
      return
    }
    const now = this.host.now()
    const previous = this.host.store.get(botId)
    const chain = botModelRelayChain(bot)
    const failuresMap = new Map<RelaySlot, RelayFailureEntry>()
    for (const [key, cooldown] of Object.entries(previous.cooldowns ?? {})) {
      const slot = Number(key)
      if ((slot === 1 || slot === 2 || slot === 3) && cooldown.until > now) {
        failuresMap.set(slot, {
          slot,
          reason: cooldown.reason,
          ...(cooldown.detail ? { detail: cooldown.detail } : {})
        })
      }
    }
    failuresMap.set(fromSlot, {
      slot: fromSlot,
      reason: classification.reason,
      ...(classification.detail ? { detail: classification.detail } : {})
    })
    const chainSlots = new Set(chain.map((slot) => slot.slot))
    const failures = [...failuresMap.values()]
      .filter((entry) => chainSlots.has(entry.slot))
      .sort((left, right) => left.slot - right.slot)
    const cooldownFailures = (previous.cooldowns?.[String(fromSlot)]?.failures ?? 0) + 1
    const cooldown: RelayCooldown = {
      until:
        now + relayBackoffMs(classification.reason, cooldownFailures, classification.resetsAt, now),
      at: now,
      reason: classification.reason,
      failures: cooldownFailures,
      failureTurnId: failedTurnId,
      ...(classification.detail ? { detail: classification.detail } : {})
    }
    const until = failures
      .map((entry) => previous.cooldowns?.[String(entry.slot)]?.until ?? cooldown.until)
      .reduce<number | undefined>(
        (earliest, value) => (earliest === undefined || value < earliest ? value : earliest),
        undefined
      )
    this.host.store.update(botId, (current) => {
      let next = withRelayCooldown(
        { ...current, revision: current.revision + 1 },
        fromSlot,
        cooldown
      )
      next = pushRelayHistory(next, {
        at: now,
        from: fromSlot,
        to: null,
        reason: classification.reason,
        actor: 'auto',
        sessionId,
        turnId: failedTurnId,
        ...(classification.detail ? { detail: classification.detail } : {})
      })
      return {
        ...next,
        halted: {
          at: now,
          fromSlot,
          failures,
          sessionId,
          turnId: failedTurnId,
          reason: classification.reason,
          ...(until !== undefined ? { until } : {})
        }
      }
    })
    this.host.emitChanged(botId)
    const sessionHost = this.host.hostNow()
    if (sessionHost) {
      await this.host.appendAuditRow(
        sessionHost,
        sessionId,
        relayAuditId('halted', sessionId, failedTurnId, 'all'),
        modelRelayTranslate(
          'halted',
          'Model relay stopped: all available models failed ({{failures}}). Retry Model 1 or edit the relay chain.',
          { failures: modelRelayFailureSummary(failures) }
        ),
        'warning'
      )
    }
    this.host.deps.notifyOwner?.(bot, failures)
  }

  async evaluateSwitchbackLocked(
    botId: string,
    now: number
  ): Promise<(() => Promise<void>) | void> {
    const bot = this.host.botById(botId)
    if (!bot?.modelRelay?.enabled) {
      return
    }
    const state = this.host.store.get(botId)
    if (!relaySwitchbackReady(state, now)) {
      return
    }
    // A turn just handed to the backup shows as work only once it starts.
    const hasOpenClaim = () => {
      for (const claim of this.host.claims.values()) {
        if (claim.botId === botId && relayClaimOpen(claim)) {
          return true
        }
      }
      return false
    }
    if (hasOpenClaim()) {
      return
    }
    const switchback = state.switchback!
    const workEpochBefore = this.host.workEpoch(botId)
    const sessionHost = this.host.hostNow()
    if (sessionHost) {
      const chats = new Set([...switchback.sessions, ...(this.host.workingChats.get(botId) ?? [])])
      for (const sessionId of chats) {
        try {
          const work = await sessionHost.currentWork(sessionId)
          if (work && (work.working() || work.activeTurn() !== null)) {
            return
          }
        } catch {
          // A closed or unopenable chat no longer holds the task.
        }
      }
    }
    // Invalidate switchback if any new work started or claim opened during awaited checks.
    if (this.host.workEpoch(botId) !== workEpochBefore || hasOpenClaim()) {
      return
    }
    const target = botModelRelayPrimarySetup(bot)
    const updated = this.host.store.update(botId, (current) => {
      if (!current.switchback || current.switchback.sourceSlot !== switchback.sourceSlot) {
        return current
      }
      // Preserve any active temporary override so automatic switchback never overwrites composer picks.
      let next: BotModelRelayRuntimeState = {
        ...clearRelayCooldown(current, 1),
        activeSlot: 1,
        since: now,
        revision: current.revision + 1,
        switchback: undefined,
        manual: undefined
      }
      next = pushRelayHistory(next, {
        at: now,
        from: switchback.sourceSlot,
        to: 1,
        reason: 'switchback',
        actor: 'auto',
        ...(switchback.sessions[0] ? { sessionId: switchback.sessions[0] } : {}),
        ...(switchback.failedTurnId ? { turnId: switchback.failedTurnId } : {})
      })
      return next
    })
    if (updated.activeSlot !== 1) {
      return
    }
    this.host.emitChanged(botId)
    if (sessionHost) {
      for (const sessionId of switchback.sessions) {
        await this.host.appendAuditRow(
          sessionHost,
          sessionId,
          relayAuditId('switchback', sessionId, switchback.failedTurnId ?? '', 1),
          modelRelayTranslate(
            'switchback',
            'Model {{from}} finished the task. Model relay switched back to Model 1 ({{model}}).',
            { from: switchback.sourceSlot, model: modelLabel(target) }
          )
        )
      }
    }
    return () => this.host.syncActiveSlotChange(botId, switchback.sourceSlot, 1)
  }

  /** Cooldown recovery and switchback sweep. */
  tick(now = this.host.now()): Promise<void> {
    if (this.host.isDisposed()) {
      return Promise.resolve()
    }
    const tasks: Promise<void>[] = []
    for (const bot of this.host.deps.bots()) {
      const state = this.host.store.peek(bot.id)
      if (!state) {
        continue
      }
      const expiredPrimary =
        state.cooldowns?.['1'] !== undefined && state.cooldowns['1'].until <= now
      const hasExpired = Object.values(state.cooldowns ?? {}).some(
        (cooldown) => cooldown.until <= now
      )
      if (hasExpired) {
        tasks.push(
          this.host.serialize(bot.id, async () => {
            const current = this.host.store.get(bot.id)
            let next = current
            let changed = false
            for (const [key, cooldown] of Object.entries(current.cooldowns ?? {})) {
              const slot = Number(key)
              if ((slot === 1 || slot === 2 || slot === 3) && cooldown.until <= now) {
                next = clearRelayCooldown(next, slot)
                changed = true
              }
            }
            if (!changed) {
              return
            }
            next = { ...next, revision: next.revision + 1 }
            this.host.store.update(bot.id, () => next)
            this.host.emitChanged(bot.id)
            const sessionHost = this.host.hostNow()
            if (expiredPrimary && sessionHost && current.switchback) {
              const sessionId = current.switchback.sessions[0] ?? bot.chatSessionId ?? undefined
              if (sessionId) {
                await this.host.appendAuditRow(
                  sessionHost,
                  sessionId,
                  relayAuditId('recovered', sessionId, current.switchback.failedTurnId ?? '', 1),
                  modelRelayTranslate('recovered', 'Model relay: Model 1 is available again.')
                )
              }
            }
          })
        )
      }
      if (state.activeSlot > 1 && state.switchback) {
        tasks.push(
          (async () => {
            const postSync = await this.host.serialize(bot.id, () =>
              this.evaluateSwitchbackLocked(bot.id, now)
            )
            if (postSync) {
              await postSync()
            }
          })()
        )
      }
    }
    return Promise.all(tasks).then(() => undefined)
  }

  async syncActiveSlotChange(
    botId: string,
    from: RelaySlot,
    to: RelaySlot,
    options?: SyncBotRelayOptions
  ): Promise<void> {
    const bot = this.host.botById(botId)
    if (!bot || !this.host.deps.onActiveSlotChanged) {
      return
    }
    try {
      await this.host.deps.onActiveSlotChanged(botId, from, to, bot, options)
    } catch (error) {
      this.host.warn('syncing relay slot change failed', error)
    }
  }
}
