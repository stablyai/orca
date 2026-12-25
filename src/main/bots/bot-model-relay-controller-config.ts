import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { Bot } from '#shared/bot-types'
import {
  botModelRelayBackupSetups,
  botModelRelayChain,
  botModelRelayPrimarySetup,
  relayBackoffMs,
  type RelaySlot
} from '#shared/bots/bot-model-relay'
import {
  clearRelayCooldown,
  pushRelayHistory,
  withRelayCooldown,
  type BotModelRelayRuntimeState
} from '#shared/bots/bot-model-relay-state'
import { modelRelayTranslate } from './bot-model-relay-copy'
import {
  modelLabel,
  relayAuditId,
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
  switchSlot(
    botId: string,
    slot: RelaySlot
  ): Promise<{ state: BotModelRelayRuntimeState; bot: Bot }> {
    return this.serialize(botId, async () => {
      const bot = this.botById(botId)
      if (!bot) {
        throw new Error('bot_not_found')
      }
      const configured =
        slot === 1
          ? botModelRelayPrimarySetup(bot)
          : botModelRelayBackupSetups(bot.modelRelay, true).find((entry) => entry.slot === slot)
      if (!configured) {
        throw new Error('relay_slot_unconfigured')
      }
      const now = this.now()
      const previous = this.store.get(botId)
      const halted = previous.halted
      const wasHalted = halted !== undefined
      const state = this.store.update(botId, (current) => {
        let next: BotModelRelayRuntimeState = {
          ...clearRelayCooldown(current, slot),
          activeSlot: slot,
          since: now,
          revision: current.revision + 1,
          halted: undefined,
          override: undefined,
          manual: { slot, at: now }
        }
        if (slot > 1) {
          if (bot.modelRelay?.enabled) {
            const previousSwitchback =
              current.switchback?.sourceSlot === slot ? current.switchback : undefined
            next = {
              ...next,
              switchback: {
                targetSlot: 1,
                sourceSlot: slot === 2 ? 2 : 3,
                armedAt: now,
                sessions:
                  previousSwitchback?.sessions ?? (halted?.sessionId ? [halted.sessionId] : []),
                ...(wasHalted
                  ? {}
                  : previousSwitchback?.completedAt !== undefined
                    ? { completedAt: previousSwitchback.completedAt }
                    : {})
              }
            }
          } else {
            next = { ...next, switchback: undefined }
          }
        } else {
          next = { ...next, switchback: undefined }
        }
        return pushRelayHistory(next, {
          at: now,
          from: current.activeSlot,
          to: slot,
          reason: wasHalted ? 'resume' : 'manual',
          actor: 'user',
          ...(halted?.sessionId ? { sessionId: halted.sessionId } : {}),
          ...(halted?.turnId ? { turnId: halted.turnId } : {})
        })
      })
      this.emitChanged(botId)
      const host = this.hostNow()
      if (wasHalted && halted?.sessionId && halted.turnId && host) {
        const resumeKey = `${halted.sessionId}:${halted.turnId}`
        const resumeClaim: RelayClaim = {
          botId,
          sessionId: halted.sessionId,
          failedTurnId: halted.turnId,
          fromSlot: halted.fromSlot,
          reason: halted.reason ?? 'provider_unavailable',
          baseRevision: state.revision,
          at: now,
          state: 'pending',
          aliases: [halted.turnId]
        }
        this.claims.set(resumeKey, resumeClaim)
        const named = await this.turnItemId(host, halted.sessionId, halted.turnId)
        if (named) {
          this.aliasClaim(halted.sessionId, resumeClaim, named)
        }
        const sent = await this.sendContinuation({
          bot,
          sessionId: halted.sessionId,
          failedTurnId: halted.turnId,
          failedItemId: named,
          target: configured,
          at: now
        })
        if (sent.kind === 'ok') {
          resumeClaim.state = 'continued'
          resumeClaim.nextSend = sent.send
          for (const alias of resumeClaim.aliases) {
            this.nextSends.set(`${halted.sessionId}:${alias}`, sent.send)
          }
          await this.appendAuditRow(
            host,
            halted.sessionId,
            relayAuditId('retry', halted.sessionId, halted.turnId, slot),
            modelRelayTranslate(
              'retry',
              'Model relay: retrying Model {{slot}} ({{model}}) for the paused task.',
              { slot, model: modelLabel(configured) }
            )
          )
        } else {
          const claim = this.claims.get(resumeKey)
          if (claim) {
            claim.state = 'halted'
          }
          this.store.update(botId, (current) => ({
            ...withRelayCooldown(current, slot, {
              at: now,
              until: now + relayBackoffMs('switch_failed', 1, undefined, now),
              reason: 'switch_failed',
              detail: sent.detail
            }),
            halted: {
              at: now,
              fromSlot: slot,
              failures: [
                { slot, reason: 'switch_failed', ...(sent.detail ? { detail: sent.detail } : {}) }
              ],
              sessionId: halted.sessionId,
              turnId: halted.turnId,
              reason: 'switch_failed'
            },
            revision: current.revision + 1
          }))
          this.emitChanged(botId)
        }
      }
      await this.syncActiveSlotChange(botId, previous.activeSlot, slot)
      return { state: this.store.get(botId), bot: this.botById(botId) ?? bot }
    })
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
    if (claim) {
      claim.state = 'aborted'
    }
  }

  protected markHaltedClaim(key: string): void {
    const claim = this.claims.get(key)
    if (claim) {
      claim.state = 'halted'
    }
  }

  protected relayConfigured(bot: Bot): boolean {
    return bot.modelRelay?.enabled === true && botModelRelayChain(bot).length > 1
  }

  /** Whether another model, or a retry once the network is back, carries a failed turn on. Waits for the relay to claim the turn, then to
   *  decide; false at once for a chat whose bot has no relay. */
  async turnTakenOver(sessionId: string, turnIds: readonly string[]): Promise<boolean> {
    const claimed = () =>
      turnIds.map((id) => this.claimForTurn(sessionId, id)).find((claim) => claim !== undefined)
    const bot = this.botOfSession(sessionId, this.hostNow())
    if (!claimed() && (!bot || !this.relayConfigured(bot))) {
      return false
    }
    const claimBy = Date.now() + CLAIM_WAIT_MS
    const decideBy = Date.now() + DECISION_WAIT_MS
    while (!this.disposed) {
      const claim = claimed()
      if (claim && claim.state !== 'pending') {
        return relayClaimOpen(claim) || claim.state === 'resolved'
      }
      if (Date.now() > (claim ? decideBy : claimBy)) {
        return false
      }
      await new Promise((resolve) => setTimeout(resolve, CLAIM_POLL_MS))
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
    if (!running) {
      return
    }
    const host = this.hostNow()
    if (!host) {
      return
    }
    const bot = this.botOfSession(sessionId, host)
    if (!bot) {
      return
    }
    this.noteWorkingChat(bot.id, sessionId)
    const state = this.store.get(bot.id)
    if (state.activeSlot <= 1 || !state.switchback || state.switchback.completedAt === undefined) {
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
