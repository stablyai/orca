// WeCom bridge: pairing, LocalConnectorAdmission, seam delivery, prompt answering, and seam watch.
import type { Bot } from '#shared/bot-types'
import type { ConnectorPrompt } from '#shared/connectors/connector-cloud-contract'
import {
  LocalConnectorAdmission,
  type ChatPlace,
  type InboundMessage
} from '../local-connectors/admission'
import { canIncludeLocalGroupAttachments } from '../local-connectors/sender-role'
import { deliverAdmittedWeComInbound } from './wecom-bridge-inbound'
import { localOwnedTurnReplyProse } from '../external-conversations/local-connector-replies'
import { rewatchLocal } from '../external-conversations/external-conversation-watch-audiences'
import type { ConversationWatchListener } from '../external-conversations/external-conversation-events'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import type { ConversationKey } from '../external-conversations/external-conversation-types'
import {
  parseWeComConversationExternalId,
  wecomConversationExternalId,
  wecomReplyAccount
} from '#shared/connectors/wecom-addressing'
import type { WeComBotCredential, WeComBotCredentialPatch } from './wecom-credential-store'
import { extractWeComText, type WeComEventBody, type WeComInboundMessage } from './wecom-protocol'
import type { WeComStateStore } from './wecom-state-store'
import type { WeComTransport } from './wecom-transport'
import { quotePrefixOf, stripWeComGroupMention } from './wecom-text'
import { listWeComMediaRefs, prepareWeComInboundMedia } from './wecom-media'
import {
  answerPendingWeComPrompt,
  conversationTargetOf,
  sendMarkdownWeCom
} from './wecom-prompt-format'
import { WeComPairingClaimHandler } from './wecom-pairing-claim'
import {
  clearWeComPromptRetryState,
  publishWeComPrompt,
  type WeComPendingPromptEntry
} from './wecom-prompt-publish'

export type WeComBridgeDeps = {
  getBots: () => Bot[]
  getCredential: (botWid: string) => WeComBotCredential | undefined
  updateCredential: (
    botWid: string,
    patch: WeComBotCredentialPatch,
    expected?: (existing: WeComBotCredential) => boolean
  ) => Promise<WeComBotCredential | null>
  getTransport: (botWid: string) => WeComTransport | null
  seam: () => ExternalConversationSeam | null
  host: () => ExternalConversationHost
  stateStore: WeComStateStore
  pairing: {
    ensure: (botWid: string) => string
    matches: (botWid: string, text: string) => boolean
    clear: (botWid: string) => void
  }
  now: () => number
  onOwnerPaired?: (
    botId: string,
    botWid: string,
    ownerUserId: string,
    ownerName?: string
  ) => Promise<void>
  onStateChanged?: () => void
  onCredentialsChanged?: (botWid: string) => void
}

export class WeComBridge {
  private readonly admission: LocalConnectorAdmission
  private readonly pendingPrompts = new Map<string, WeComPendingPromptEntry>()
  private readonly promptRetries = new Map<string, number>()
  private readonly promptRetryTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly promptInflight = new Map<string, Promise<void>>()
  private readonly handledTurns = new Set<string>()
  private readonly seenMsgIds = new Set<string>()
  private readonly inflight = new Set<Promise<unknown>>()
  private readonly pairingClaims: WeComPairingClaimHandler
  private unwatch: (() => void) | null = null
  private watchedSeam: ExternalConversationSeam | null = null
  private readonly emitWatchEvent = (event: Parameters<ConversationWatchListener>[0]): void => {
    try {
      this.handleSeamEvent(event)
    } catch (error) {
      console.warn('[wecom-bridge] seam watch event failed', error)
    }
  }

  constructor(private readonly deps: WeComBridgeDeps) {
    this.admission = new LocalConnectorAdmission('wecom', { now: deps.now })
    this.pairingClaims = new WeComPairingClaimHandler(deps)
  }

  private track<T>(work: Promise<T>): Promise<T> {
    this.inflight.add(work)
    void work.then(
      () => this.inflight.delete(work),
      () => this.inflight.delete(work)
    )
    return work
  }

  async whenIdle(): Promise<void> {
    while (this.inflight.size > 0 || this.pairingClaims.pendingClaims.length > 0) {
      await Promise.allSettled([...this.inflight, ...this.pairingClaims.pendingClaims])
    }
  }

  startWatching(): void {
    const seam = this.deps.seam()
    if (!seam) {
      return
    }
    if (this.unwatch && this.watchedSeam === seam) {
      return
    }
    const prev = this.unwatch
    this.watchedSeam = seam
    this.unwatch = rewatchLocal(seam, this.deps.host(), prev, (e) => this.emitWatchEvent(e))
  }

  stopWatching(): void {
    this.unwatch?.()
    this.unwatch = null
    this.watchedSeam = null
    this.pendingPrompts.clear()
    this.promptRetries.clear()
    for (const timer of this.promptRetryTimers.values()) {
      clearTimeout(timer)
    }
    this.promptRetryTimers.clear()
    this.handledTurns.clear()
  }

  clearBot(botWid: string): void {
    this.admission.clearAccount(botWid)
    for (const key of Array.from(this.pendingPrompts.keys())) {
      if (parseWeComConversationExternalId(key)?.botWid === botWid) {
        this.pendingPrompts.delete(key)
        clearWeComPromptRetryState(
          { retries: this.promptRetries, timers: this.promptRetryTimers },
          key
        )
      }
    }
    this.pairingClaims.clearBot(botWid)
    for (const key of Array.from(this.seenMsgIds)) {
      if (key.startsWith(`${botWid}:`)) {
        this.seenMsgIds.delete(key)
      }
    }
  }

  private markMsgSeen(botWid: string, msgid: string | undefined): boolean {
    if (!msgid) {
      return false
    }
    const key = `${botWid}:${msgid}`
    if (this.seenMsgIds.has(key)) {
      return true
    }
    this.seenMsgIds.add(key)
    if (this.seenMsgIds.size > 5_000) {
      this.seenMsgIds.delete(this.seenMsgIds.keys().next().value!)
    }
    return false
  }

  pendingPromptCount(): number {
    return this.pendingPrompts.size
  }

  private findOrcaBot(botId: string): Bot | null {
    return this.deps.getBots().find((b) => b.id === botId) ?? null
  }

  handleInbound(botWid: string, body: WeComInboundMessage, callbackReqId: string): Promise<void> {
    return this.track(this.handleInboundInner(botWid, body, callbackReqId))
  }

  private async handleInboundInner(
    botWid: string,
    body: WeComInboundMessage,
    _callbackReqId: string
  ): Promise<void> {
    if (this.markMsgSeen(botWid, body.msgid)) {
      return
    }
    const cred = this.deps.getCredential(botWid)
    const transport = this.deps.getTransport(botWid)
    const base = conversationTargetOf(body)
    if (!cred || !transport || !base || !body.from?.userid || !body.msgid) {
      return
    }
    const { kind, chatId } = base
    const externalId = wecomConversationExternalId({ botWid, chatId, kind })
    const senderUserId = body.from.userid
    const now = this.deps.now()
    const rawText = extractWeComText(body)
    const cleanText = stripWeComGroupMention(rawText, kind)
    const mediaRefs = listWeComMediaRefs(body)

    void this.deps.stateStore.noteUser(botWid, senderUserId, undefined, now).catch(() => undefined)
    if (kind === 'group') {
      void this.deps.stateStore.noteGroup(botWid, chatId, now).catch(() => undefined)
    } else if (senderUserId === cred.ownerUserId) {
      void this.deps.stateStore.noteOwnerDm(botWid, now).catch(() => undefined)
    }

    if (!cred.ownerUserId) {
      await this.pairingClaims.handleUnclaimedInbound(
        cred,
        transport,
        kind,
        chatId,
        senderUserId,
        rawText,
        now
      )
      return
    }

    const orcaBot = this.findOrcaBot(cred.botId)
    if (!orcaBot) {
      return
    }

    const place: ChatPlace = { kind, chatId, externalId }
    const hasAttachment = mediaRefs.length > 0
    const allowGroupAttachment =
      kind === 'dm' ||
      canIncludeLocalGroupAttachments(
        orcaBot,
        'wecom',
        botWid,
        cred.ownerUserId,
        chatId,
        senderUserId
      )
    const msg: InboundMessage = {
      accountId: botWid,
      place,
      author: { id: senderUserId },
      text: cleanText || null,
      hasContent: Boolean(cleanText || (hasAttachment && allowGroupAttachment)),
      mentioned: true,
      conversationId: chatId
    }
    const decision = await this.admission.evaluateThread(orcaBot, cred.ownerUserId, msg, now)
    if (decision.kind !== 'admit') {
      if (decision.kind === 'notice') {
        const sent = await sendMarkdownWeCom(transport, chatId, kind, decision.text)
        if (!sent) {
          decision.releaseNotice()
        }
      } else if (decision.kind === 'no_content') {
        await sendMarkdownWeCom(
          transport,
          chatId,
          kind,
          '目前支持文本、语音、图片和文件消息，请重新发送。'
        )
      }
      return
    }

    // Admitted.
    const seam = this.deps.seam()
    if (!seam) {
      await sendMarkdownWeCom(transport, chatId, kind, 'Orca 会话引擎尚未就绪，请稍后再试。')
      return
    }

    const key: ConversationKey = { source: 'wecom', externalId }
    const replyBinding = cred.installationId ? { bindingId: cred.installationId } : {}
    const replyRef = { account: wecomReplyAccount(botWid), ...replyBinding }
    const senderName = orcaBot.members.find(
      (m) => m.id === senderUserId && m.source === 'wecom'
    )?.name

    // 2. Answer a pending prompt when appropriate.
    const pending = this.pendingPrompts.get(externalId)
    if (
      pending &&
      (await answerPendingWeComPrompt({
        pending,
        pendingPrompts: this.pendingPrompts,
        externalId,
        key,
        orcaBot,
        botWid,
        credOwnerUserId: cred.ownerUserId,
        senderUserId,
        ...(senderName ? { senderName } : {}),
        role: decision.role,
        kind,
        chatId,
        cleanText,
        hasAttachment,
        body,
        replyRef,
        seam,
        host: this.deps.host()
      }))
    ) {
      return
    }

    // 3. Media download and prompt build.
    let promptText = cleanText
    let images: string[] = []
    const quotePrefix = quotePrefixOf(body.quote)
    const parts: (string | undefined)[] = [quotePrefix, cleanText || undefined]
    if (hasAttachment) {
      const media = await prepareWeComInboundMedia(transport, body, parts, {
        agent: orcaBot.agent,
        ensureChat: () => this.deps.host().chat?.ensure()
      }).catch(() => null)
      if (!media || !media.text) {
        await sendMarkdownWeCom(transport, chatId, kind, '附件下载失败，请重新发送。')
        return
      }
      promptText = media.text
      images = media.images
      if (media.notice) {
        await sendMarkdownWeCom(transport, chatId, kind, media.notice)
      }
    } else {
      promptText = parts
        .filter((p): p is string => Boolean(p))
        .join('\n\n')
        .trim()
    }
    if (!promptText) {
      promptText = '（附件）'
    }

    await deliverAdmittedWeComInbound(seam, this.deps.host(), transport, {
      botWid,
      msgId: body.msgid,
      senderUserId,
      ...(senderName ? { senderName } : {}),
      chatId,
      kind,
      externalId,
      orcaBot,
      role: decision.role,
      promptText,
      replyRef,
      rawText,
      cleanText,
      quotePrefix,
      images
    })
  }

  handleEvent(botWid: string, body: WeComEventBody, callbackReqId: string): Promise<void> {
    return this.track(this.handleEventInner(botWid, body, callbackReqId))
  }

  private async handleEventInner(
    botWid: string,
    body: WeComEventBody,
    _callbackReqId: string
  ): Promise<void> {
    if (this.markMsgSeen(botWid, body.msgid)) {
      return
    }
    const cred = this.deps.getCredential(botWid)
    const transport = this.deps.getTransport(botWid)
    if (!cred || !transport) {
      return
    }
    const base = conversationTargetOf(body)
    if (!base) {
      return
    }
    const externalId = wecomConversationExternalId({ botWid, chatId: base.chatId, kind: base.kind })
    // WeCom template card button_interaction: surface a hint to reply by number or text.
    const eventType = body.event?.eventtype
    if (eventType === 'template_card_event' && this.pendingPrompts.has(externalId)) {
      await sendMarkdownWeCom(
        transport,
        base.chatId,
        base.kind,
        '请直接回复数字序号选择选项，或回复文字回答。'
      )
    }
  }

  private handleSeamEvent(event: Parameters<ConversationWatchListener>[0]): void {
    if (event.kind === 'snapshot') {
      for (const entry of event.conversations) {
        if (
          entry.conversation.source === 'wecom' &&
          entry.prompt &&
          entry.prompt.raisedBy !== 'orca'
        ) {
          void this.showPrompt(entry.conversation.externalId, entry.prompt)
        }
      }
      return
    }
    if (event.conversation.source !== 'wecom') {
      return
    }
    const target = parseWeComConversationExternalId(event.conversation.externalId)
    if (!target) {
      return
    }
    const transport = this.deps.getTransport(target.botWid)
    if (event.kind === 'unlinked') {
      this.pendingPrompts.delete(event.conversation.externalId)
      clearWeComPromptRetryState(
        { retries: this.promptRetries, timers: this.promptRetryTimers },
        event.conversation.externalId
      )
      return
    }
    if (event.kind === 'turn-started') {
      return
    }
    if (event.kind === 'prompt') {
      const externalId = event.conversation.externalId
      if (event.answered || event.closed || event.prompt.raisedBy === 'orca') {
        const current = this.pendingPrompts.get(externalId)
        if (current && current.prompt.promptId === event.prompt.promptId) {
          this.pendingPrompts.delete(externalId)
          clearWeComPromptRetryState(
            { retries: this.promptRetries, timers: this.promptRetryTimers },
            externalId,
            undefined,
            event.prompt.promptId
          )
        }
        return
      }
      void this.showPrompt(externalId, event.prompt)
      return
    }
    if (event.kind === 'turn-ended') {
      const text = localOwnedTurnReplyProse(event)
      if (!text || !transport) {
        return
      }
      const stamp = `${event.conversation.externalId}\0${event.answerDeliveryId ?? ''}\0${event.turnId ?? ''}\0${event.at}\0${text}`
      if (this.handledTurns.has(stamp)) {
        return
      }
      if (this.handledTurns.size > 1_000) {
        this.handledTurns.delete(this.handledTurns.keys().next().value!)
      }
      this.handledTurns.add(stamp)
      void sendMarkdownWeCom(transport, target.chatId, target.kind, text)
    }
  }

  private async showPrompt(externalId: string, prompt: ConnectorPrompt): Promise<void> {
    await publishWeComPrompt(
      {
        pendingPrompts: this.pendingPrompts,
        retries: this.promptRetries,
        timers: this.promptRetryTimers,
        inFlight: this.promptInflight,
        getCredential: this.deps.getCredential,
        getTransport: this.deps.getTransport,
        seam: this.deps.seam,
        now: this.deps.now
      },
      externalId,
      prompt
    )
  }
}

export { conversationTargetOf } from './wecom-prompt-format'
