// Bridges WechatRouter events to ExternalConversationSeam and delegates reply outbox draining.
// v1 is one owner plus explicitly listed members: no status cards, no threads, no prompt cards.
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { resolveInboundAttachments } from '../external-conversations/connector-inbound-attachments'
import { deliverLocalMessage } from '../external-conversations/local-connector-admission'
import type { ConnectorAsker } from '../../shared/connectors/connector-cloud-contract'
import { isWechatTrigger } from '../../shared/automation-wechat-triggers'
import type { AutomationRunEvent } from '../../shared/automation-event-triggers'
import type { Automation } from '../../shared/automations/automation-definition'
import { wechatConversationExternalId, wechatReplyAccount } from './wechat-addressing'
import type { WechatRoutedMessage } from './wechat-router'
import type { WechatInboundOutcome } from './wechat-router'
import { WechatReplyDrainer } from './wechat-reply-drainer'
import { WechatAttachmentAdapter } from './wechat-attachments'
import type { WechatApiClient } from './wechat-api-client'
import type { WechatStateStore } from './wechat-state-store'

/** The immediate "got it" sent once a message is admitted; exported so the receipt test can
 *  assert on it without repeating the copy. */
export const WECHAT_INBOUND_RECEIPT_TEXT = 'Got it — looking into your message now.'

export type WechatBridgeDeps = {
  seam: () => ExternalConversationSeam | null
  host: () => ExternalConversationHost
  stateStore: WechatStateStore
  getClient: (wechatBotId: string) => WechatApiClient | null
  listConnectedBotIds: () => string[]
  getRouter: () => WechatRouterLike
  replyJournal?: () => ConnectorReplyJournal | null
  now?: () => number
  outboxRetryBaseMs?: number
  /** The host's automations, so a wechat.message rule can be matched and run locally. */
  automations?: () => readonly Pick<Automation, 'id' | 'enabled' | 'bot' | 'on'>[]
  runForEvent?: (
    automationId: string,
    event: AutomationRunEvent,
    gate?: WechatAutomationGate
  ) => Promise<unknown>
}

/** The runtime's admission re-check: a binding revoked after the bridge submitted must stop
 *  the event before a run starts. */
export type WechatAutomationGate = { live: () => boolean }

/** The bridge only needs the router's shape; kept loose so tests can stub it. */
type WechatRouterLike = {
  handleMessage: (
    app: WechatRoutedMessage['app'],
    message: WechatRoutedMessage['message']
  ) => Promise<WechatInboundOutcome>
}

export class WechatBridge {
  private readonly deps: WechatBridgeDeps
  private readonly drainer: WechatReplyDrainer
  private unwatch: (() => void) | null = null
  private readonly triggerRetries = new Map<string, number>()
  private readonly retryTimers = new Map<string, ReturnType<typeof setTimeout>>()
  /** Bumped per account on clearBot so a retry scheduled before a disconnect knows it is stale. */
  private readonly botGenerations = new Map<string, number>()

  constructor(deps: WechatBridgeDeps) {
    this.deps = deps
    this.drainer = new WechatReplyDrainer({
      stateStore: deps.stateStore,
      getClient: deps.getClient,
      listConnectedBotIds: deps.listConnectedBotIds,
      replyJournal: deps.replyJournal,
      retryBaseMs: deps.outboxRetryBaseMs
    })
  }

  startWatching(): void {
    const seam = this.unwatch ? null : this.deps.seam()
    if (!seam) {
      return
    }
    this.unwatch = seam.watch(this.deps.host(), (event) => {
      // v1 delivers through the outbox; turn-end events need no direct handling yet.
      if (event.kind === 'turn-ended') {
        void this.drainer.drain()
      }
    })
  }

  stopWatching(): void {
    this.unwatch?.()
    this.unwatch = null
    this.drainer.stop()
  }

  clearBot(wechatBotId: string): void {
    this.drainer.clearBot(wechatBotId)
    this.botGenerations.set(wechatBotId, (this.botGenerations.get(wechatBotId) ?? 0) + 1)
    // A disconnect also stops the deferred automation retries that still hold this account's
    // events: they must not admit new work after the link is revoked.
    const prefix = `${wechatBotId}:`
    for (const [key, timer] of this.retryTimers) {
      if (key.startsWith(prefix)) {
        clearTimeout(timer)
        this.retryTimers.delete(key)
        this.triggerRetries.delete(key)
      }
    }
  }

  drainReplies(onlyWechatBotId?: string): Promise<void> {
    return this.drainer.drain(onlyWechatBotId)
  }

  /** Wakes the outbox drainer after the shared journal fills WeChat reply rows. */
  repliesFilled(): void {
    void this.drainer.drain()
  }

  /** Cancels every deferred automation retry and advances each account's generation, so a
   *  connector switch-off cannot leave a timer admitting work under a stopped bridge. */
  cancelAllRetries(): void {
    for (const [key, timer] of this.retryTimers) {
      clearTimeout(timer)
      this.retryTimers.delete(key)
    }
    this.triggerRetries.clear()
    for (const id of this.botGenerations.keys()) {
      this.botGenerations.set(id, (this.botGenerations.get(id) ?? 0) + 1)
    }
  }

  /** What one inbound message became: a refused start or a binding that moved mid-flight leaves
   *  the poller's seen mark and context store untouched, and re-delivers the message. */
  async dispatchInbound(routed: WechatRoutedMessage): Promise<WechatInboundOutcome> {
    const seam = this.deps.seam()
    if (!seam) {
      return 'refused'
    }
    this.startWatching()
    const { app, bot, message, role } = routed
    const externalId = wechatConversationExternalId(app.wechatBotId, message.fromUserId)
    const key = { source: 'wechat' as const, externalId }
    // Media is downloaded and attached after the sender is admitted, before the turn starts.
    const client = this.deps.getClient(app.wechatBotId)
    let prompt = message.text
    let images: string[] | undefined
    // v1 reads the owner's media only: a listed member's attachments are never fetched, so the
    // download stays behind the owner check.
    if (client && message.media?.length && role === 'owner') {
      const resolved = await resolveInboundAttachments(
        new WechatAttachmentAdapter(client, message.media),
        undefined,
        { agent: bot.agent }
      )
      prompt = [message.text, ...resolved.promptLines].filter((part) => part.length > 0).join('\n')
      if (resolved.inlineImagePaths.length > 0) {
        images = resolved.inlineImagePaths
      }
    }
    // A disconnect during the download detaches the client: admitting after it would start a
    // conversation and automations for a bot the owner just unlinked.
    if (this.deps.getClient(app.wechatBotId) !== client) {
      return 'refused'
    }
    const asker: ConnectorAsker = {
      userId: message.fromUserId,
      ...(routed.app.ownerName && role === 'owner' ? { name: routed.app.ownerName } : {}),
      role,
      text: prompt,
      place: { kind: 'direct_message', id: message.fromUserId },
      context: []
    }
    // Store the message's reply token before the conversation is admitted: the drainer can see
    // a filled row while delivery is still in flight, and must not send without the token. The
    // store write itself happens before any await, so no drain can observe a filled row first.
    if (message.contextToken) {
      this.deps.stateStore.setMessageContextToken(
        app.wechatBotId,
        message.messageId,
        message.contextToken
      )
    }
    const reply = { account: wechatReplyAccount(app.wechatBotId) }
    const host = this.deps.host()
    const delivery = await deliverLocalMessage(seam, host, key, message.messageId, {
      agent: bot.agent,
      target: { kind: 'bot-chat', botId: bot.id },
      prompt,
      ...(images ? { images } : {}),
      asker,
      reply
    })
    // A concurrent disconnect detaches the client without invalidating the capture; the receipt
    // then would speak for a bot the owner just disconnected, so send it only while live.
    if (this.deps.getClient(app.wechatBotId) === client) {
      this.sendReceipt(client, message.fromUserId, message.contextToken, delivery)
      // Automation matching is gated on the same live check: a disconnect or same-account
      // re-setup during the delivery wait must not admit a first handoff for the old actor.
      // Fire-and-forget: a pending automation lane must not hold the rest of the poll batch.
      void this.runMessageTriggers(routed)
    }
    if (delivery.outcome === 'refused') {
      console.warn('[wechat] conversation start refused', {
        wechatBotId: app.wechatBotId,
        reason: delivery.reason
      })
      // A refused start admits no conversation, so its message must not run automations either.
      return 'refused'
    }
    return 'admitted'
  }

  /** A wechat.message rule this bot owns: the admitted message is its event, run like any
   *  trigger. Each handoff is awaited and re-checked against the account generation, so the
   *  poller's ack follows durable acceptance and a disconnect between handoffs stops the rest. */
  private async runMessageTriggers(routed: WechatRoutedMessage): Promise<void> {
    const run = this.deps.runForEvent
    if (!run) {
      return
    }
    const generation = this.botGenerations.get(routed.app.wechatBotId) ?? 0
    for (const automation of this.deps.automations?.() ?? []) {
      if ((this.botGenerations.get(routed.app.wechatBotId) ?? 0) !== generation) {
        return
      }
      if (!automation.enabled || automation.bot?.botId !== routed.bot.id) {
        continue
      }
      for (const trigger of automation.on ?? []) {
        if (!isWechatTrigger(trigger) || trigger.event !== 'message') {
          continue
        }
        // The wechat.message feature is owner-triggered: a member's message only runs a rule
        // that names that sender explicitly.
        if (
          routed.role !== 'owner' &&
          !(trigger.from?.length && trigger.from.includes(routed.message.fromUserId))
        ) {
          continue
        }
        if (trigger.from?.length && !trigger.from.includes(routed.message.fromUserId)) {
          continue
        }
        const event: AutomationRunEvent = {
          triggerId: trigger.id,
          source: 'wechat',
          event: 'message',
          key: routed.message.messageId,
          occurredAt: this.deps.now?.() ?? Date.now(),
          actorId: routed.message.fromUserId,
          ...(routed.message.text ? { text: routed.message.text } : {})
        }
        await run(automation.id, event, {
          live: () =>
            (this.botGenerations.get(routed.app.wechatBotId) ?? 0) === generation &&
            this.deps.listConnectedBotIds().includes(routed.app.wechatBotId)
        })
          .then(() => {
            this.triggerRetries.delete(`${routed.app.wechatBotId}:${automation.id}:${event.key}`)
          })
          .catch((error: unknown) => {
            console.warn('[wechat] automation run failed', { automationId: automation.id, error })
            // The handoff failed before admission: re-check the binding so a disconnect or
            // relink during the await does not schedule a retry for the revoked link.
            if ((this.botGenerations.get(routed.app.wechatBotId) ?? 0) !== generation) {
              return
            }
            this.retryTrigger(automation.id, event, routed.app.wechatBotId, generation)
          })
      }
    }
  }

  /** A failed automation handoff is retried with backoff: the poller already committed the
   *  message, so the event must not be lost to a one-off admission failure. */
  /** Retries are scoped to one event of one automation: a success clears its counter, and each
   *  event keeps its own budget instead of sharing one per automation. */
  private retryTrigger(
    automationId: string,
    event: AutomationRunEvent,
    wechatBotId: string,
    generation: number
  ): void {
    // A disconnect after the failure bumped the generation: the old event must not schedule a
    // new timer that re-admits work under the revoked link.
    if ((this.botGenerations.get(wechatBotId) ?? 0) !== generation) {
      return
    }
    const retryKey = `${wechatBotId}:${automationId}:${event.key}`
    const attempt = (this.triggerRetries.get(retryKey) ?? 0) + 1
    if (attempt > 3) {
      this.triggerRetries.delete(retryKey)
      return
    }
    this.triggerRetries.set(retryKey, attempt)
    // A replayed failure must not leave an older timer for the same event firing afterwards:
    // cancel the tracked handle before scheduling the replacement.
    const existing = this.retryTimers.get(retryKey)
    if (existing) {
      clearTimeout(existing)
    }
    const timer = setTimeout(
      () => {
        this.retryTimers.delete(retryKey)
        // The callback re-checks the generation: a disconnect or relink after scheduling must
        // not let this timer submit the old actor and message. It also re-checks the live
        // binding, so a retry scheduled before revocation cannot admit work after it.
        if ((this.botGenerations.get(wechatBotId) ?? 0) !== generation) {
          return
        }
        if (!this.deps.listConnectedBotIds().includes(wechatBotId)) {
          return
        }
        void this.deps
          .runForEvent?.(automationId, event, {
            live: () =>
              (this.botGenerations.get(wechatBotId) ?? 0) === generation &&
              this.deps.listConnectedBotIds().includes(wechatBotId)
          })
          .then(() => {
            this.triggerRetries.delete(retryKey)
          })
          .catch(() => this.retryTrigger(automationId, event, wechatBotId, generation))
      },
      1_000 * 2 ** (attempt - 1)
    )
    timer.unref?.()
    this.retryTimers.set(retryKey, timer)
  }

  /** An immediate "got it" for the owner: the turn that answers can run long, and silence reads as
   *  a dead bot. Best-effort: a receipt that fails never blocks or repeats the answer. */
  private sendReceipt(
    client: WechatApiClient | null,
    fromUserId: string,
    contextToken: string | undefined,
    delivery: { outcome: string }
  ): void {
    // The receipt is a reply to the inbound message: without its context token the send would
    // leave the reply-only contract, so a token-less message gets no acknowledgment.
    if (delivery.outcome === 'refused' || !client || !contextToken) {
      return
    }
    void client
      .sendMessage(fromUserId, WECHAT_INBOUND_RECEIPT_TEXT, contextToken)
      .catch((error: unknown) => {
        console.warn('[wechat] receipt send failed', { error })
      })
  }
}
