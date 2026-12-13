// Drains filled DingTalk rows from the shared journal outbox: finalizes the turn's card or sends Markdown
// through the proactive OpenAPI (never a session webhook, which expires), resuming partial sends.
import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import {
  drainLocalReplies,
  localReplyText
} from '../external-conversations/local-connector-replies'
import { isDingTalkTransientError } from './dingtalk-http'
import {
  DINGTALK_EMOTION_DONE,
  DINGTALK_EMOTION_THINKING,
  sendDingTalkEmotion
} from './dingtalk-card-api'
import { dingtalkReplyAccount, markdownTitle, splitDingTalkMarkdown } from './dingtalk-message-text'
import type { DingTalkRestClient, DingTalkTarget } from './dingtalk-rest-client'
import type { DingTalkStateStore } from './dingtalk-state-store'
import type { DingTalkCards } from './dingtalk-status-cards'
import {
  MAX_MESSAGES,
  MESSAGE_CHUNK_LIMIT,
  outboxTarget,
  planDingTalkAnswer
} from './dingtalk-answer-plan'

export { planDingTalkAnswer } from './dingtalk-answer-plan'

const PAGE_SIZE = 50
const RETRY_BASE_MS = 1_000
const RETRY_MAX_MS = 30_000
const DONE = 1_000_000

type Filled = JournalConnectorReplyRow & { fill: NonNullable<JournalConnectorReplyRow['fill']> }

export type DingTalkReplyDrainerDeps = {
  stateStore: DingTalkStateStore
  cards: DingTalkCards
  getClient: (clientId: string) => DingTalkRestClient | null
  listConnectedClientIds: () => string[]
  getBotName: (clientId: string) => string
  /** Card ids of turns still running, which the orphan sweep must leave alone. */
  liveCardIds: (clientId: string) => Set<string>
  replyJournal?: () => ConnectorReplyJournal | null
  now?: () => number
  retryBaseMs?: number
}

export class DingTalkReplyDrainer {
  private readonly deps: DingTalkReplyDrainerDeps
  private readonly now: () => number
  private readonly running = new Map<string, Promise<void>>()
  private readonly again = new Set<string>()
  private readonly retryTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly attempts = new Map<string, number>()
  private readonly tokens = new Map<string, object>()

  constructor(deps: DingTalkReplyDrainerDeps) {
    this.deps = deps
    this.now = deps.now ?? Date.now
  }

  stop(): void {
    this.tokens.clear()
    this.again.clear()
    this.retryTimers.forEach((timer) => clearTimeout(timer))
    this.retryTimers.clear()
    this.attempts.clear()
  }

  clearApp(clientId: string): void {
    this.tokens.delete(clientId)
    this.again.delete(clientId)
    clearTimeout(this.retryTimers.get(clientId))
    this.retryTimers.delete(clientId)
    this.attempts.delete(clientId)
  }

  async drain(onlyClientId?: string): Promise<void> {
    const journal = this.deps.replyJournal?.() ?? null
    if (!journal) {
      return
    }
    const ids = onlyClientId ? [onlyClientId] : this.deps.listConnectedClientIds()
    await Promise.all(ids.map((id) => this.singleFlight(journal, id)))
  }

  private singleFlight(journal: ConnectorReplyJournal, clientId: string): Promise<void> {
    const existing = this.running.get(clientId)
    if (existing) {
      this.again.add(clientId)
      return existing
    }
    const run = (async () => {
      do {
        this.again.delete(clientId)
        await this.drainApp(journal, clientId)
      } while (this.again.has(clientId))
    })().finally(() => this.running.delete(clientId))
    this.running.set(clientId, run)
    return run
  }

  private async drainApp(journal: ConnectorReplyJournal, clientId: string): Promise<void> {
    const client = this.deps.getClient(clientId)
    if (!client) {
      return
    }
    const account = dingtalkReplyAccount(clientId)
    const token = this.tokens.get(clientId) ?? {}
    this.tokens.set(clientId, token)
    let after: string | null = null
    let failed = false
    for (;;) {
      let page: JournalConnectorReplyRow[]
      try {
        page = await journal.readOwed(account, after, PAGE_SIZE)
      } catch {
        this.scheduleRetry(clientId)
        return
      }
      after = page.at(-1)?.deliveryId ?? after
      await drainLocalReplies(
        journal,
        account,
        'dingtalk',
        page,
        async (first, ids) => {
          if (this.tokens.get(clientId) !== token) {
            return false
          }
          await this.deliver(client, first, ids)
          return true
        },
        (error) => {
          failed = true
          console.warn('[dingtalk] reply delivery failed; will retry', {
            clientId,
            error: error instanceof Error ? error.name : 'unknown'
          })
        }
      )
      if (this.tokens.get(clientId) !== token) {
        return
      }
      if (page.length < PAGE_SIZE) {
        break
      }
    }
    try {
      await this.sweepOrphans(journal, client)
    } catch {
      failed = true
    }
    if (failed) {
      this.scheduleRetry(clientId)
    } else {
      this.attempts.delete(clientId)
    }
  }

  private async deliver(
    client: DingTalkRestClient,
    row: Filled,
    ids: readonly string[]
  ): Promise<void> {
    const { clientId } = client
    const { stateStore, cards } = this.deps
    const key = row.fill.answerDeliveryId
    if (stateStore.getSentParts(clientId, key) >= DONE) {
      return
    }
    const externalId = row.conversation.externalId
    const target = outboxTarget(externalId, clientId)
    if (!target) {
      return
    }
    const answered = new Set(ids)
    const card = stateStore
      .listPendingCards(clientId, externalId)
      .find((c) => c.deliveryIds.some((id) => answered.has(id)))
    const prose = localReplyText(row.fill)
    if (prose === null) {
      // Quiet or stopped turns still close their card, so it never spins as Thinking.
      if (card) {
        await cards.finalize(
          client,
          card.outTrackId,
          row.fill.outcome === 'stop_covered' ? 'Stopped.' : 'Done.'
        )
        stateStore.removePendingCard(clientId, card.outTrackId)
      }
      return
    }
    const botName = this.deps.getBotName(clientId)
    const { outcome, tookMs } = row.fill
    const footer =
      outcome === 'answered' && tookMs !== undefined
        ? `${botName} · Took ${Math.max(1, Math.round(tookMs / 1_000))}s`
        : botName
    const parts = planDingTalkAnswer(`${prose}\n\n---\n${footer}`, card !== undefined)
    for (let index = stateStore.getSentParts(clientId, key); index < parts.length; index++) {
      if (index === 0 && card) {
        try {
          await cards.finalize(client, card.outTrackId, parts[0])
        } catch (error) {
          if (isDingTalkTransientError(error)) {
            throw error
          }
          // The card is gone or refused: the answer goes as plain messages instead.
          stateStore.removePendingCard(clientId, card.outTrackId)
          await this.sendAll(
            client,
            target,
            splitDingTalkMarkdown(`${prose}\n\n---\n${footer}`, MESSAGE_CHUNK_LIMIT),
            key,
            botName
          )
          return
        }
      } else {
        await client.sendMarkdown(target, markdownTitle(parts[index], botName), parts[index])
      }
      stateStore.setSentParts(clientId, key, index + 1, this.now())
    }
    stateStore.setSentParts(clientId, key, DONE, this.now())
    if (card) {
      stateStore.removePendingCard(clientId, card.outTrackId)
    }
    this.markDone(client, externalId, ids)
  }

  private async sendAll(
    client: DingTalkRestClient,
    target: DingTalkTarget,
    chunks: string[],
    key: string,
    botName: string
  ): Promise<void> {
    for (const chunk of chunks.slice(0, MAX_MESSAGES)) {
      await client.sendMarkdown(target, markdownTitle(chunk, botName), chunk)
    }
    this.deps.stateStore.setSentParts(client.clientId, key, DONE, this.now())
  }

  private markDone(client: DingTalkRestClient, externalId: string, ids: readonly string[]): void {
    const chat = this.deps.stateStore.getChat(client.clientId, externalId)
    if (!chat) {
      return
    }
    for (const msgId of ids) {
      void sendDingTalkEmotion(
        client,
        chat.openConversationId,
        msgId,
        DINGTALK_EMOTION_THINKING,
        true
      )
        .catch(() => undefined)
        .then(() =>
          sendDingTalkEmotion(client, chat.openConversationId, msgId, DINGTALK_EMOTION_DONE)
        )
        .catch(() => undefined)
    }
  }

  /** Closes cards from before a restart whose deliveries the journal no longer owes. */
  private async sweepOrphans(
    journal: ConnectorReplyJournal,
    client: DingTalkRestClient
  ): Promise<void> {
    const { clientId } = client
    const live = this.deps.liveCardIds(clientId)
    const candidates = this.deps.stateStore
      .listPendingCards(clientId)
      .filter((c) => !live.has(c.outTrackId))
    if (candidates.length === 0) {
      return
    }
    const account = dingtalkReplyAccount(clientId)
    const owed = new Set(
      (await journal.read()).filter((r) => r.account === account).map((r) => r.deliveryId)
    )
    for (const card of candidates) {
      if (card.deliveryIds.every((id) => !owed.has(id))) {
        await this.deps.cards
          .finalize(client, card.outTrackId, 'Stopped.', '5')
          .catch((error: unknown) => {
            if (isDingTalkTransientError(error)) {
              throw error
            }
          })
        this.deps.stateStore.removePendingCard(clientId, card.outTrackId)
      }
    }
  }

  private scheduleRetry(clientId: string): void {
    if (this.retryTimers.has(clientId)) {
      return
    }
    const attempt = this.attempts.get(clientId) ?? 0
    this.attempts.set(clientId, attempt + 1)
    const delay = Math.min(RETRY_MAX_MS, (this.deps.retryBaseMs ?? RETRY_BASE_MS) * 2 ** attempt)
    const timer = setTimeout(() => {
      this.retryTimers.delete(clientId)
      void this.drain(clientId)
    }, delay)
    timer.unref?.()
    this.retryTimers.set(clientId, timer)
  }
}
