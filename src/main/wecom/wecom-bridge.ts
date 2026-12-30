// Bridges WeComRouter decisions to ExternalConversationSeam; keeps each callback's stream and drains replies.
import { readFile } from 'node:fs/promises'
import { basename } from 'node:path'
import { formatPlanSteps } from '../local-connectors/plan-steps'
import type { OutboundFileItem, OutboundFileSendResult } from '../local-connectors/outbound-files'
import type { Bot } from '#shared/bot-types'
import {
  WECOM_LIMITS,
  parseWecomConversationExternalId,
  splitWecomText,
  wecomDeliveryId,
  type WeComInboundMessage
} from '#shared/connector-bot-wecom-contract'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import { deliverLocalMessage } from '../external-conversations/local-connector-admission'
import type {
  ConversationEvent,
  ConversationSnapshot
} from '../external-conversations/external-conversation-events'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { asLocalBridge } from '../external-conversations/external-conversation-watch-audiences'
import type { WeComStateStore } from './wecom-state-store'
import { buildWecomStartInput, wecomMediaSendBody, wecomSendBody } from './wecom-bridge-delivery'
import { uploadWecomMedia } from './wecom-outbound-files'
import { wecomReplyText } from './wecom-reply-copy'
import { stripWecomThinkTags } from './wecom-think'
import { drainWecomOutbox, wecomAsyncWindowOpen } from './wecom-reply-drain'
import { prepareWecomInbound, type WeComMediaFetcher } from './wecom-media'
import type { WeComRouteDecision, WeComRoutedMessage, WeComRouterDeps } from './wecom-router'
import { WeComRouter } from './wecom-router'
import { WeComStreamReply } from './wecom-stream-reply'
import type { WeComWsClient } from './wecom-ws-client'

const RETRY_BASE_MS = 1_000
const RETRY_MAX_MS = 30_000
/** A reply WeCom keeps refusing is left owed after this many tries, and said so once. */
const MAX_DELIVERY_ATTEMPTS = 8

export type WeComBridgeDeps = {
  seam: () => ExternalConversationSeam | null
  host: () => ExternalConversationHost
  stateStore: WeComStateStore
  getClient: (wecomBotId: string) => WeComWsClient | null
  listConnectedBotIds: () => string[]
  getBot: (wecomBotId: string) => Bot | null
  getInstallationId: (wecomBotId: string) => string | undefined
  replyJournal: () => ConnectorReplyJournal | null
  /** Test hook for picture downloads; production uses the host's proxy-aware fetch. */
  fetchMedia?: WeComMediaFetcher
  now?: () => number
}

export class WeComBridge {
  readonly router: WeComRouter
  private readonly streams: WeComStreamReply
  private readonly reqOwners = new Map<string, string>()
  /** The callback whose stream is open for a conversation, by external id. */
  private readonly openFor = new Map<string, string>()
  private readonly draining = new Map<string, Promise<Set<string>>>()
  /** A fill arrived while a drain ran; read the journal once more before releasing it. */
  private readonly drainAgain = new Set<string>()
  private readonly retryTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly retryAttempts = new Map<string, number>()
  private readonly attempts = new Map<string, number>()
  private readonly abandoned = new Set<string>()
  /** Parts of a long answer WeCom already took, so a retry never resends them. */
  private readonly partsTaken = new Map<string, number>()
  private unwatch: (() => void) | null = null

  constructor(
    private readonly deps: WeComBridgeDeps,
    routerDeps: WeComRouterDeps
  ) {
    this.router = new WeComRouter(routerDeps)
    this.streams = new WeComStreamReply({
      reply: (reqId, body) => {
        const client = this.clientOf(reqId)
        if (!client) {
          return Promise.reject(new Error('wecom_disconnected'))
        }
        return client.reply(reqId, body)
      },
      onExpired: (reqId) => this.reqOwners.delete(reqId),
      now: this.now
    })
  }

  private now = (): number => this.deps.now?.() ?? Date.now()

  private clientOf(reqId: string): WeComWsClient | null {
    const owner = this.reqOwners.get(reqId)
    return owner ? (this.deps.getClient(owner) ?? null) : null
  }

  startWatching(): void {
    const seam = this.unwatch ? null : this.deps.seam()
    if (seam) {
      this.unwatch = seam.watch(asLocalBridge(this.deps.host()), (event) => {
        void this.handleSeamEvent(event).catch((error: unknown) =>
          console.warn('[wecom-bridge]', error)
        )
      })
    }
  }

  stopWatching(): void {
    this.unwatch?.()
    this.unwatch = null
    this.streams.closeAll()
    this.reqOwners.clear()
    this.openFor.clear()
  }

  /** Forgets one bot's streams, pending retries and progress. */
  clearBot(wecomBotId: string): void {
    this.router.clearAccount(wecomBotId)
    for (const [externalId, reqId] of this.openFor) {
      if (this.reqOwners.get(reqId) === wecomBotId) {
        this.openFor.delete(externalId)
      }
    }
    for (const [reqId, owner] of this.reqOwners) {
      if (owner === wecomBotId) {
        this.reqOwners.delete(reqId)
      }
    }
    clearTimeout(this.retryTimers.get(wecomBotId))
    this.retryTimers.delete(wecomBotId)
    this.retryAttempts.delete(wecomBotId)
    for (const key of [this.attempts, this.partsTaken]) {
      for (const id of key.keys()) {
        if (id.startsWith(`${wecomBotId}\0`)) {
          key.delete(id)
        }
      }
    }
    this.abandoned.forEach((key) => key.startsWith(`${wecomBotId}\0`) && this.abandoned.delete(key))
  }

  handleMessage = (wecomBotId: string, message: WeComInboundMessage): Promise<void> =>
    this.route(wecomBotId, message).catch((error: unknown) =>
      console.warn('[wecom-bridge] inbound message failed', error)
    )

  private async route(wecomBotId: string, message: WeComInboundMessage): Promise<void> {
    const decision: WeComRouteDecision = await this.router.route(wecomBotId, message)
    if (decision.kind === 'ignore') {
      return
    }
    if (decision.kind === 'paired') {
      await this.say(wecomBotId, message.reqId, wecomReplyText('claimed'))
      return
    }
    if (decision.kind === 'unsupported') {
      await this.say(wecomBotId, message.reqId, wecomReplyText('unsupported'))
      return
    }
    if (decision.kind === 'notice') {
      try {
        await this.say(wecomBotId, message.reqId, decision.text)
      } catch (error) {
        decision.releaseNotice()
        throw error
      }
      return
    }
    await this.dispatch(decision)
  }

  /** A whole answer in one bubble, for a message that starts no turn. */
  private async say(wecomBotId: string, reqId: string, text: string): Promise<void> {
    this.reqOwners.set(reqId, wecomBotId)
    try {
      await this.streams.open(reqId, text)
      await this.streams.finish(reqId)
    } finally {
      this.reqOwners.delete(reqId)
    }
  }

  private async dispatch(routed: WeComRoutedMessage): Promise<void> {
    const seam = this.deps.seam()
    const client = this.deps.getClient(routed.wecomBotId)
    if (!seam || !client) {
      return
    }
    const { reqId } = routed.message
    this.reqOwners.set(reqId, routed.wecomBotId)
    // First and unawaited: WeCom closes a callback with no reply in `firstReplyMs`, and the agent
    // must not wait on the platform's acknowledgement to start.
    void this.streams.open(reqId).catch(() => undefined)
    this.startWatching()
    const previous = this.openFor.get(routed.externalId)
    if (previous && previous !== reqId) {
      // Retire the earlier stream now (finish abandons its slot synchronously), but do not hold up
      // message admission while WeCom acknowledges it.
      void this.streams.finish(previous).catch(() => undefined)
      this.reqOwners.delete(previous)
    }
    this.openFor.set(routed.externalId, reqId)
    const key = { source: 'wecom' as const, externalId: routed.externalId }
    try {
      const prepared = await prepareWecomInbound({
        message: routed.message,
        text: routed.text,
        agent: routed.bot.agent,
        ensureChat: () => this.deps.host().chat?.ensure(),
        ...(this.deps.fetchMedia ? { fetcher: this.deps.fetchMedia } : {})
      })
      // A picture nobody could read gets a clear error; the caption still starts its own turn.
      if (prepared.failed) {
        await this.end(routed.externalId, wecomReplyText('mediaFailed'))
        if (!routed.text.trim()) {
          return
        }
      }
      const delivery = await deliverLocalMessage(
        seam,
        this.deps.host(),
        key,
        wecomDeliveryId(routed.message.msgId),
        buildWecomStartInput(routed, prepared.text, prepared.images)
      )
      if (delivery.outcome !== 'accepted') {
        await this.end(routed.externalId, wecomReplyText('notStarted'))
      }
    } catch (error) {
      await this.end(routed.externalId, wecomReplyText('notStarted'))
      throw error
    }
  }

  /** Ends the conversation's open stream, with `text` or as it stands when WeCom refuses it. */
  private async end(externalId: string, text?: string): Promise<void> {
    const reqId = this.openFor.get(externalId)
    this.openFor.delete(externalId)
    if (reqId) {
      await this.streams.finish(reqId, text).catch(() => undefined)
      this.reqOwners.delete(reqId)
    }
  }

  repliesFilled(): void {
    void this.drainReplies()
  }

  drainReplies = (onlyWecomBotId?: string): Promise<Set<string>> =>
    Promise.all(
      (onlyWecomBotId ? [onlyWecomBotId] : this.deps.listConnectedBotIds()).map((id) =>
        this.drainBot(id)
      )
    ).then((sets) => new Set(sets.flatMap((set) => [...set])))

  /** Uploads and sends the shared owner's files; words queued before them already went out. */
  sendFiles = async (
    externalId: string,
    _replyId: string,
    files: readonly OutboundFileItem[]
  ): Promise<OutboundFileSendResult> => {
    const parsed = parseWecomConversationExternalId(externalId)
    const client = parsed ? this.deps.getClient(parsed.wecomBotId) : null
    if (!parsed || !client?.isConnected) {
      return { sent: 0, failed: 'unreachable' }
    }
    if (!wecomAsyncWindowOpen(this.deps.stateStore, parsed.wecomBotId, externalId, this.now())) {
      return { sent: 0, failed: 'rejected', failedDetail: 'the proactive message window closed' }
    }
    // The shared owner queued the words before calling this; they must reach the chat first.
    await this.drainReplies(parsed.wecomBotId)
    let sent = 0
    for (const item of files) {
      const kind: 'image' | 'file' = item.isImage ? 'image' : 'file'
      const filename = basename(item.name).slice(0, 255)
      if (!filename) {
        return { sent, failed: 'unreadable' }
      }
      let submitted = false
      try {
        const bytes = await readFile(item.path)
        const mediaId = await uploadWecomMedia(client, { kind, filename, bytes })
        submitted = true
        const ack = await client.send(wecomMediaSendBody(parsed.place, kind, mediaId))
        if (ack.errcode !== 0) {
          console.warn('[wecom] media message refused', ack.errcode)
          return { sent, failed: 'rejected', failedDetail: 'WeCom refused the media message' }
        }
        sent += 1
      } catch (error) {
        console.warn(
          '[wecom] could not send a file',
          error instanceof Error ? error.message : 'unknown'
        )
        // WeCom may have taken the message even though its acknowledgment never arrived.
        return submitted
          ? { sent, failed: 'unknown_outcome' }
          : { sent, failed: 'rejected', failedDetail: 'the upload or send failed' }
      }
    }
    return { sent }
  }

  private drainBot(wecomBotId: string): Promise<Set<string>> {
    const running = this.draining.get(wecomBotId)
    if (running) {
      this.drainAgain.add(wecomBotId)
      return running
    }
    const run = (async () => {
      try {
        const delivered = new Set<string>()
        do {
          this.drainAgain.delete(wecomBotId)
          for (const externalId of await this.drainOnce(wecomBotId)) {
            delivered.add(externalId)
          }
        } while (this.drainAgain.has(wecomBotId) && !this.retryTimers.has(wecomBotId))
        return delivered
      } finally {
        this.draining.delete(wecomBotId)
        this.drainAgain.delete(wecomBotId)
      }
    })()
    this.draining.set(wecomBotId, run)
    return run
  }

  private async drainOnce(wecomBotId: string): Promise<Set<string>> {
    const journal = this.deps.replyJournal()
    const client = this.deps.getClient(wecomBotId)
    if (!journal || !client?.isConnected || this.retryTimers.has(wecomBotId)) {
      // Nothing goes out while the socket is away; the reconnect drains what is owed.
      return new Set()
    }
    const botKey = `${wecomBotId}\0`
    const delivered = await drainWecomOutbox({
      journal,
      wecomBotId,
      stateStore: this.deps.stateStore,
      botName: this.deps.getBot(wecomBotId)?.name ?? 'Orca',
      installationId: this.deps.getInstallationId(wecomBotId),
      isCurrent: () => this.deps.getClient(wecomBotId) === client,
      isAbandoned: (answerKey) => this.abandoned.has(answerKey),
      onFailure: (answerKey) => {
        const tries = (this.attempts.get(answerKey) ?? 0) + 1
        this.attempts.set(answerKey, tries)
        if (tries >= MAX_DELIVERY_ATTEMPTS) {
          this.abandoned.add(answerKey)
          console.warn('[wecom] giving up on a reply after', tries, 'tries; it stays owed')
        }
      },
      deliver: (externalId, text, answerKey) =>
        this.deliverText(wecomBotId, externalId, text, `${wecomBotId}\0${answerKey}`),
      now: this.now
    })
    if (!delivered) {
      this.scheduleRetry(wecomBotId)
      return new Set()
    }
    this.retryAttempts.delete(wecomBotId)
    for (const key of [...this.attempts.keys(), ...this.partsTaken.keys()]) {
      if (key.startsWith(botKey)) {
        this.attempts.delete(key)
        this.partsTaken.delete(key)
      }
    }
    return delivered
  }

  /**
   * The answer ends the conversation's open stream with its first part; the rest, or all of it when
   * no stream is open, goes out as new messages. False when WeCom takes no more there today.
   */
  private async deliverText(
    wecomBotId: string,
    externalId: string,
    text: string,
    answerKey: string
  ): Promise<boolean> {
    const client = this.deps.getClient(wecomBotId)
    if (!client) {
      throw new Error('wecom_disconnected')
    }
    // Proactive messages are new bubbles: a thinking block belongs only to the callback's stream.
    const pieces = splitWecomText(stripWecomThinkTags(text), WECOM_LIMITS.streamContentMaxBytes)
    const taken = this.partsTaken.get(answerKey) ?? 0
    const reqId = this.openFor.get(externalId)
    if (taken === 0 && reqId && this.streams.isOpen(reqId)) {
      try {
        if (await this.streams.finish(reqId, pieces[0])) {
          this.partsTaken.set(answerKey, 1)
        }
      } catch {
        // Refused: the whole answer goes out as new messages instead.
      }
    }
    if (reqId) {
      await this.end(externalId)
    }
    const rest = pieces.slice(this.partsTaken.get(answerKey) ?? 0)
    if (rest.length === 0) {
      return true
    }
    if (!wecomAsyncWindowOpen(this.deps.stateStore, wecomBotId, externalId, this.now())) {
      return false
    }
    const parsed = parseWecomConversationExternalId(externalId)
    if (!parsed) {
      return false
    }
    for (const piece of rest) {
      const ack = await client.send(wecomSendBody(parsed.place, piece))
      if (ack.errcode !== 0) {
        throw new Error(`wecom_send_refused_${ack.errcode}`)
      }
      this.partsTaken.set(answerKey, (this.partsTaken.get(answerKey) ?? 0) + 1)
    }
    return true
  }

  private scheduleRetry(wecomBotId: string): void {
    if (this.retryTimers.has(wecomBotId)) {
      return
    }
    const attempt = this.retryAttempts.get(wecomBotId) ?? 0
    this.retryAttempts.set(wecomBotId, attempt + 1)
    const timer = setTimeout(
      () => {
        this.retryTimers.delete(wecomBotId)
        void this.drainReplies(wecomBotId)
      },
      Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** attempt)
    )
    timer.unref?.()
    this.retryTimers.set(wecomBotId, timer)
  }

  private async handleSeamEvent(event: ConversationEvent | ConversationSnapshot): Promise<void> {
    if (event.kind === 'snapshot' || event.conversation.source !== 'wecom') {
      return
    }
    const { externalId } = event.conversation
    const reqId = this.openFor.get(externalId)
    if (event.kind === 'activity') {
      if (reqId) {
        const line = event.text || wecomReplyText('working')
        const plan = formatPlanSteps(event.steps ?? [])
        this.streams.setThink(reqId, plan ? `${line}\n\n${plan}` : line)
      }
      return
    }
    if (event.kind === 'turn-ended') {
      const owner = parseWecomConversationExternalId(externalId)?.wecomBotId
      const delivered = owner ? await this.drainReplies(owner) : new Set<string>()
      // Nothing is owed for the turn (its answer is not journalled): the stream ends as it stands.
      if (reqId && !delivered.has(externalId)) {
        await this.end(externalId)
      }
    }
  }
}
