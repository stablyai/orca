import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import {
  drainLocalReplies,
  localReplyText
} from '../external-conversations/local-connector-replies'
import { DINGTALK_CARD_BYTES, DingTalkCardPreview } from './dingtalk-card-preview'
import type { DingTalkDiagnostics } from './dingtalk-diagnostics'
import { DingTalkRequestError } from './dingtalk-http'
import { splitDingTalkMarkdown } from './dingtalk-markdown'
import { readDingTalkKey, type DingTalkAddress } from './dingtalk-message'
import { dingTalkReceiptKey, type DingTalkMessageLedger } from './dingtalk-message-ledger'
import type { DingTalkOpenApi } from './dingtalk-open-api'

export const dingTalkReplyAccount = (installationId: string): string => `dingtalk:${installationId}`

export class DingTalkReplies {
  readonly account: string
  private readonly previews = new Map<string, DingTalkCardPreview>()
  private running = false
  private pending = false
  private stopped = false
  private attempt = 0
  private retry?: ReturnType<typeof setTimeout>

  constructor(
    private readonly installationId: string,
    private readonly api: DingTalkOpenApi,
    private readonly ledger: DingTalkMessageLedger,
    private readonly journal: () => ConnectorReplyJournal | null,
    private readonly diagnostics: DingTalkDiagnostics
  ) {
    this.account = dingTalkReplyAccount(installationId)
  }

  private cardId(msgId: string) {
    return `orca-${dingTalkReceiptKey(this.account, msgId).slice(0, 32)}`
  }

  preview(address: DingTalkAddress, msgId: string, readText: () => string): void {
    if (this.stopped || this.previews.has(msgId)) {
      return
    }
    const id = this.cardId(msgId)
    this.previews.set(
      msgId,
      new DingTalkCardPreview(
        this.api,
        id,
        async () => {
          const key = dingTalkReceiptKey(id, 'published')
          if (!(await this.ledger.contains(key))) {
            await this.api.createCard(address.target, id)
            await this.ledger.claim(key)
          }
        },
        readText
      )
    )
    void this.api.react(address.conversationId, msgId, '🤔Thinking').catch(() => undefined)
  }

  endPreview(msgId: string): void {
    this.previews.get(msgId)?.stop()
  }

  stop(): void {
    this.stopped = true
    clearTimeout(this.retry)
    this.previews.forEach((card) => card.stop())
    this.previews.clear()
  }

  wake(): void {
    this.pending = true
    if (this.running || this.retry || this.stopped) {
      return
    }
    this.running = true
    void this.drain().finally(() => {
      this.running = false
      if (this.pending && !this.stopped) {
        this.wake()
      }
    })
  }

  private async drain(): Promise<void> {
    const journal = this.journal()
    this.pending = false
    if (!journal) {
      return
    }
    let after: string | null = null
    let retry = false
    try {
      while (!this.stopped) {
        const rows = await journal.readOwed(this.account, after, 50)
        await drainLocalReplies(
          journal,
          this.account,
          'dingtalk',
          rows,
          async ({ conversation, fill }) => {
            const address = readDingTalkKey(conversation.externalId)
            if (address?.installationId !== this.installationId || this.stopped) {
              return false
            }
            await this.deliver(address, fill.answerDeliveryId, localReplyText(fill))
            return true
          },
          (error) => {
            this.diagnostics.record('delivery_failed')
            retry ||=
              !(error instanceof DingTalkRequestError) ||
              error.kind === 'rate_limit' ||
              error.kind === 'unavailable'
          }
        )
        if (rows.length < 50) {
          break
        }
        after = rows.at(-1)?.deliveryId ?? null
      }
    } catch {
      retry = true
      this.diagnostics.record('delivery_failed')
    }
    if (retry && !this.stopped) {
      this.retry = setTimeout(
        () => {
          this.retry = undefined
          this.wake()
        },
        Math.min(30_000, 1_000 * 2 ** Math.min(this.attempt++, 5))
      ).unref()
    } else {
      this.attempt = 0
    }
  }

  private async deliver(
    address: DingTalkAddress,
    msgId: string,
    text: string | null
  ): Promise<void> {
    const id = this.cardId(msgId)
    const done = dingTalkReceiptKey(id, 'answered')
    if (await this.ledger.contains(done)) {
      return
    }
    const preview = this.previews.get(msgId)
    preview?.stop()
    await preview?.work
    this.previews.delete(msgId)
    let cardDone = false
    if (await this.ledger.contains(dingTalkReceiptKey(id, 'published'))) {
      if (!text || Buffer.byteLength(text) <= DINGTALK_CARD_BYTES) {
        try {
          if (text) {
            await this.api.streamCard(id, text, true)
          }
          await this.api.updateCard(id, text ?? '', 'done')
          cardDone = true
        } catch (error) {
          if (!(error instanceof DingTalkRequestError) || error.kind !== 'rejected') {
            throw error
          }
        }
      }
      if (!cardDone) {
        await this.api
          .updateCard(id, 'Reply follows as a message.', 'failed')
          .catch(() => undefined)
      }
    }
    if (text && !cardDone) {
      for (const [index, chunk] of splitDingTalkMarkdown(text).entries()) {
        const key = dingTalkReceiptKey(id, 'chunk', String(index))
        if (!(await this.ledger.contains(key))) {
          await this.api.sendMarkdown(address.target, chunk)
          await this.ledger.claim(key)
        }
      }
    }
    await this.ledger.claim(done)
    await this.api.react(address.conversationId, msgId, '🤔Thinking', true).catch(() => undefined)
    await this.api.react(address.conversationId, msgId, '🥳Done').catch(() => undefined)
  }
}
