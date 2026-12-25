import type { Bot } from '#shared/bot-types'
import {
  relayFailureLostConnection,
  relayFailureMayBeNetwork,
  type RelayFailureClassification
} from '#shared/bots/bot-model-relay-failure'
import { modelRelayTranslate } from './bot-model-relay-copy'
import {
  modelLabel,
  relayAuditId,
  type RelayClaim,
  type RelayControllerCollabHost
} from './bot-model-relay-controller-support'

const NETWORK_POLL_MS = 15_000
/** Retries even while the probe fails, in case it can't reach what the agent can. */
const NETWORK_MAX_WAIT_MS = 30 * 60_000
/** A connection lost again this soon after a retry is the provider's problem, so models switch. */
const NETWORK_RETRY_WINDOW_MS = 10 * 60_000

/** Holds a failed turn while the network is down, then retries it on the same model. */
export class BotModelRelayNetwork {
  private readonly networkRetries = new Map<string, number>()

  constructor(private readonly host: RelayControllerCollabHost) {}

  async heldForNetwork(
    bot: Bot,
    claim: RelayClaim,
    classification: RelayFailureClassification
  ): Promise<boolean> {
    const probe = this.host.deps.networkReachable
    // Require explicit lost-connection evidence before probing public hosts so local/private
    // gateways never stall on an auth or crash error when public endpoints are blocked.
    if (
      !probe ||
      !relayFailureMayBeNetwork(classification) ||
      !relayFailureLostConnection(classification)
    ) {
      return false
    }
    const reachable = await probe()
    if (this.host.isDisposed() || claim.state !== 'pending') {
      return true
    }
    if (reachable) {
      const retriedAt = this.networkRetries.get(claim.sessionId)
      const retriedJustNow =
        retriedAt !== undefined && this.host.now() - retriedAt < NETWORK_RETRY_WINDOW_MS
      if (retriedJustNow) {
        return false
      }
    }
    claim.state = 'waiting'
    this.host.notifyClaimSettled()
    void this.retryOnceReachable(bot.id, claim, classification, reachable, probe).catch(
      (error: unknown) => {
        if (claim.state === 'waiting' || claim.state === 'pending') {
          claim.state = 'aborted'
          this.host.notifyClaimTerminal(claim, 'aborted')
        }
        this.host.warn('retry after a network outage failed', error)
      }
    )
    return true
  }

  private async retryOnceReachable(
    botId: string,
    claim: RelayClaim,
    classification: RelayFailureClassification,
    reachableNow: boolean,
    probe: () => Promise<boolean>
  ): Promise<void> {
    const { sessionId, failedTurnId } = claim
    const sessionHost = this.host.hostNow()
    if (!reachableNow && sessionHost) {
      await this.host.appendAuditRow(
        sessionHost,
        sessionId,
        relayAuditId('network-wait', sessionId, failedTurnId, claim.fromSlot),
        modelRelayTranslate(
          'networkWait',
          'Model relay: the network is down, so the model stays the same. The task retries by itself once the network is back.'
        ),
        'warning'
      )
    }
    const pollMs = this.host.deps.networkPollMs ?? NETWORK_POLL_MS
    const giveUpAt = this.host.now() + NETWORK_MAX_WAIT_MS
    let reachable = reachableNow
    while (!reachable && this.host.now() < giveUpAt) {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, pollMs).unref?.()
      })
      if (!this.stillWaiting(claim)) {
        return
      }
      reachable = await probe()
    }
    const postSync = await this.host.serialize(botId, () =>
      this.retrySameModelLocked(botId, claim, classification)
    )
    if (postSync) {
      await postSync()
    }
  }

  private stillWaiting(claim: RelayClaim): boolean {
    return (
      !this.host.isDisposed() &&
      claim.state === 'waiting' &&
      this.host.claims.get(`${claim.sessionId}:${claim.failedTurnId}`) === claim
    )
  }

  private async retrySameModelLocked(
    botId: string,
    claim: RelayClaim,
    classification: RelayFailureClassification
  ): Promise<(() => Promise<void>) | void> {
    if (!this.stillWaiting(claim)) {
      return
    }
    const { sessionId, failedTurnId } = claim
    const sessionHost = this.host.hostNow()
    const bot = this.host.botById(botId)
    if (!sessionHost?.deps.store.getRecord(sessionId) || !bot || !this.host.relayConfigured(bot)) {
      claim.state = 'aborted'
      this.host.notifyClaimTerminal(claim, 'aborted')
      return
    }
    const failedItemId = await this.host.turnItemId(sessionHost, sessionId, failedTurnId)
    if (failedItemId) {
      this.host.aliasClaim(sessionId, claim, failedItemId)
    }
    if (!this.stillWaiting(claim)) {
      return
    }
    const now = this.host.now()
    const { setup } = this.host.effectiveSetup(bot)
    this.networkRetries.set(sessionId, now)
    // Settled before the send: the retried turn is seen running while the send is still in flight.
    claim.state = 'pending'
    const sent = await this.host.sendContinuation({
      bot,
      sessionId,
      failedTurnId,
      failedItemId,
      target: setup,
      at: now
    })
    if (sent.kind === 'superseded') {
      claim.state = 'aborted'
      this.host.notifyClaimTerminal(claim, 'aborted')
      return
    }
    if (sent.kind === 'refused') {
      claim.baseRevision = this.host.store.get(botId).revision
      claim.baseUserRevision = this.host.userRevision(botId)
      return await this.host.relayLocked(botId, sessionId, failedTurnId, classification, claim.at)
    }
    await this.host.appendAuditRow(
      sessionHost,
      sessionId,
      relayAuditId('network-retry', sessionId, failedTurnId, setup.slot),
      modelRelayTranslate(
        'networkRetry',
        'Model relay: the connection was lost. Retrying the task on Model {{slot}} ({{model}}).',
        { slot: setup.slot, model: modelLabel(setup) }
      )
    )
    claim.state = 'continued'
    claim.nextSend = sent.send
    for (const alias of claim.aliases) {
      this.host.nextSends.set(`${sessionId}:${alias}`, sent.send)
    }
    this.host.notifyClaimSettled()
    this.host.emitChanged(botId)
  }

  abortWaitingForSession(sessionId: string): void {
    const aborted = new Set<RelayClaim>()
    for (const claim of this.host.claims.values()) {
      if (claim.sessionId === sessionId && claim.state === 'waiting') {
        claim.state = 'aborted'
        aborted.add(claim)
      }
    }
    for (const claim of aborted) {
      this.host.notifyClaimTerminal(claim, 'aborted')
    }
  }

  forgetBot(botId: string): void {
    for (const claim of this.host.claims.values()) {
      if (claim.botId === botId) {
        this.networkRetries.delete(claim.sessionId)
      }
    }
  }
}
