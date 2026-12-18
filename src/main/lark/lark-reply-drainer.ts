// Drains filled Feishu/Lark rows from Topo's shared journal reply outbox with bounded backoff retry.
import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import type { ConversationEvent } from '../external-conversations/external-conversation-events'
import {
  drainLocalReplies,
  enqueueLocalTurnReply,
  localOwnedTurnReplyProse,
  localReplyText,
  localTurnReplyDeliveryId
} from '../external-conversations/local-connector-replies'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import {
  deliverLarkAnswer,
  deliverLarkCard,
  resolveLarkDeliveryTarget,
  type ActiveLarkTurnUi
} from './lark-bridge-delivery'
import { buildNoteCard } from './lark-cards'
import { resolveLarkAnswerPresentation } from './lark-turn-progress'
import { larkReplyAccount } from './lark-message-text'
import {
  isLarkSendPermissionError,
  runLarkOutboxSend,
  type LarkSendOutcome
} from './lark-send-permission'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkStateStore } from './lark-state-store'
import { buildLarkStatusCardUpdater } from './lark-status-card-updater'
import { settleTurnEndStatusCard, type ClaimedLarkStatusCard } from './lark-status-cards'
import { recordLarkSentReply } from './lark-topic-history'

export { larkReplyAccount } from './lark-message-text'

const OUTBOX_PAGE_SIZE = 50
const OUTBOX_RETRY_BASE_MS = 1_000
const OUTBOX_RETRY_MAX_MS = 30_000

type FilledRow = JournalConnectorReplyRow & { fill: NonNullable<JournalConnectorReplyRow['fill']> }

export type LarkReplyDrainerDeps = {
  stateStore: LarkStateStore
  getClient: (appId: string) => LarkRestClient | null
  listConnectedAppIds: () => string[]
  getBotNameForApp: (appId: string) => string
  replyJournal?: () => ConnectorReplyJournal | null
  replyInThreadDisabled: Set<string>
  /** Claims the newest status card of the turn so the final reply can update it in place. */
  claimStatusCard?: (
    client: LarkRestClient,
    externalId: string,
    deliveryIds: readonly string[],
    answerDeliveryId: string
  ) => Promise<ClaimedLarkStatusCard | undefined>
  /** Recalls the live status card of the turn that answers these delivery ids when no reply card is sent. */
  recallStatusCard: (
    client: LarkRestClient,
    externalId: string,
    deliveryIds: readonly string[]
  ) => Promise<void>
  /** Closes pre-restart persisted status cards whose deliveries are no longer in the reply journal. */
  sweepOrphanStatusCards?: (
    journal: ConnectorReplyJournal,
    client: LarkRestClient,
    appId: string
  ) => Promise<void>
  clearAckReactions?: (appId: string, messageIds: readonly string[]) => Promise<void>
  onSendOutcome?: (appId: string, outcome: LarkSendOutcome) => void
  retryBaseMs?: number
}

export class LarkReplyDrainer {
  private readonly deps: LarkReplyDrainerDeps
  private readonly retryBaseMs: number
  private readonly running = new Map<string, Promise<void>>()
  private readonly again = new Set<string>()
  private readonly retryTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly retryAttempts = new Map<string, number>()
  private readonly drainTokens = new Map<string, object>()

  constructor(deps: LarkReplyDrainerDeps) {
    this.deps = deps
    this.retryBaseMs = deps.retryBaseMs ?? OUTBOX_RETRY_BASE_MS
  }

  stop(): void {
    this.retryTimers.forEach((timer) => clearTimeout(timer))
    ;[this.drainTokens, this.again, this.retryTimers, this.retryAttempts].forEach((m) => m.clear())
  }

  clearApp(appId: string): void {
    clearTimeout(this.retryTimers.get(appId))
    ;[this.drainTokens, this.again, this.retryTimers, this.retryAttempts].forEach((m) =>
      m.delete(appId)
    )
  }

  async drain(onlyAppId?: string): Promise<void> {
    const journal = this.deps.replyJournal?.() ?? null
    if (!journal) {
      return
    }
    const appIds = onlyAppId ? [onlyAppId] : this.deps.listConnectedAppIds()
    await Promise.all(appIds.map((appId) => this.drainAppSingleFlight(journal, appId)))
  }

  private drainAppSingleFlight(journal: ConnectorReplyJournal, appId: string): Promise<void> {
    const existing = this.running.get(appId)
    if (existing) {
      this.again.add(appId)
      return existing
    }
    const run = (async () => {
      do {
        this.again.delete(appId)
        await this.drainApp(journal, appId)
      } while (this.again.has(appId))
    })().finally(() => {
      this.running.delete(appId)
    })
    this.running.set(appId, run)
    return run
  }

  private async drainApp(journal: ConnectorReplyJournal, appId: string): Promise<void> {
    const client = this.deps.getClient(appId)
    if (!client) {
      return
    }
    const account = larkReplyAccount(appId)
    const token = this.drainTokens.get(appId) ?? {}
    this.drainTokens.set(appId, token)
    // Page with a cursor so rows that keep failing don't hide the rows behind them.
    let after: string | null = null
    let hadFailure = false
    for (;;) {
      let page: JournalConnectorReplyRow[]
      try {
        page = await journal.readOwed(account, after, OUTBOX_PAGE_SIZE)
      } catch (error) {
        console.warn('[lark-bridge] could not read reply outbox', error)
        if (this.drainTokens.get(appId) === token) {
          this.scheduleRetry(appId)
        }
        return
      }
      after = page.at(-1)?.deliveryId ?? after
      await drainLocalReplies(
        journal,
        account,
        'lark',
        page,
        async (first, ids) =>
          this.drainTokens.get(appId) === token &&
          runLarkOutboxSend({
            appId,
            send: () => this.sendGroup(client, appId, first, ids),
            onSendOutcome: this.deps.onSendOutcome,
            cleanup: async () => {
              await this.deps
                .recallStatusCard(client, first.conversation.externalId, ids)
                .catch(() => {})
              await this.deps.clearAckReactions?.(appId, ids).catch(() => {})
            }
          }),
        (error) => {
          hadFailure = true
          console.warn('[lark-bridge] reply delivery failed; will retry', { appId, error })
        }
      )
      if (this.drainTokens.get(appId) !== token) {
        return
      }
      if (page.length < OUTBOX_PAGE_SIZE) {
        break
      }
    }
    if (this.drainTokens.get(appId) === token && this.deps.sweepOrphanStatusCards) {
      try {
        await this.deps.sweepOrphanStatusCards(journal, client, appId)
      } catch (error) {
        hadFailure = true
        console.warn('[lark-bridge] orphan status card sweep failed; will retry', { appId, error })
      }
    }
    if (hadFailure) {
      this.scheduleRetry(appId)
      return
    }
    this.retryAttempts.delete(appId)
  }

  private async sendGroup(
    client: LarkRestClient,
    appId: string,
    row: FilledRow,
    deliveryIds: readonly string[]
  ): Promise<boolean> {
    const { outcome, answerDeliveryId } = row.fill
    const { externalId } = row.conversation
    const { stateStore, getBotNameForApp } = this.deps
    const markdown = localReplyText(row.fill, getBotNameForApp(appId))
    const target =
      markdown !== null
        ? resolveLarkDeliveryTarget(stateStore, getBotNameForApp, appId, externalId)
        : null
    if (markdown === null || !target) {
      await this.deps.recallStatusCard(client, externalId, deliveryIds)
      await this.deps.clearAckReactions?.(appId, deliveryIds)
      return false
    }
    const claimed = this.deps.claimStatusCard
      ? await this.deps.claimStatusCard(client, externalId, deliveryIds, answerDeliveryId)
      : (await this.deps.recallStatusCard(client, externalId, deliveryIds), undefined)
    try {
      const deliverOpts = {
        replyInThreadDisabled: this.deps.replyInThreadDisabled,
        uuid: answerDeliveryId,
        updateStatusCard: buildLarkStatusCardUpdater(
          client,
          this.deps.stateStore,
          appId,
          answerDeliveryId,
          claimed
        )
      }
      if (outcome === 'no_answer') {
        await deliverLarkCard(client, target, buildNoteCard(markdown), deliverOpts)
      } else {
        const { footerText, workSummary } = resolveLarkAnswerPresentation(
          target.botName,
          row.fill,
          claimed
        )
        const sentId = await deliverLarkAnswer(client, target, markdown, footerText, {
          ...deliverOpts,
          statusCardMessageId: claimed?.messageId,
          workSummary
        })
        recordLarkSentReply(sentId, markdown)
      }
      await this.deps.clearAckReactions?.(appId, deliveryIds)
      return true
    } finally {
      claimed?.release()
    }
  }

  /** Owns turn-ended reply delivery: outbox when queued, status card settle if active, else direct. */
  async handleTurnEnded(
    appId: string,
    event: Extract<ConversationEvent, { kind: 'turn-ended' }>,
    ended: ActiveLarkTurnUi | undefined,
    nowMs: number
  ): Promise<void> {
    const { stateStore, getBotNameForApp, replyInThreadDisabled } = this.deps
    const client = this.deps.getClient(appId)
    const journal = this.deps.replyJournal?.()
    const markdown = localOwnedTurnReplyProse(event)
    const queued = markdown
      ? await enqueueLocalTurnReply(journal, larkReplyAccount(appId), event).catch(() => false)
      : false
    if (client && ended) {
      await settleTurnEndStatusCard({
        client,
        stateStore,
        turn: ended,
        stateOnly: Boolean(event.stateOnly),
        // Outbox owns queued non-outbox replies; never also patch/post them via the status card.
        markdown: queued ? undefined : markdown,
        nowMs,
        replyInThreadDisabled,
        drainOutbox: journal ? () => void this.drain(ended.appId) : undefined
      })
    }
    if (queued && client) {
      await this.drain(appId)
    }
    const settledDirectly =
      (!event.stateOnly || !journal) && (!queued || !this.retryTimers.has(appId))
    if (client && ended && settledDirectly) {
      await this.deps.clearAckReactions?.(appId, ended.deliveryIds)
    }
    if (queued || !client || !markdown || ended) {
      return
    }
    const { externalId } = event.conversation
    const target = resolveLarkDeliveryTarget(stateStore, getBotNameForApp, appId, externalId)
    if (target) {
      const uuid = localTurnReplyDeliveryId(externalId, event.turnId, event.at, markdown)
      await deliverLarkAnswer(client, target, markdown, target.botName, {
        replyInThreadDisabled,
        uuid
      })
        .then((sentId) => {
          recordLarkSentReply(sentId, markdown)
          this.deps.onSendOutcome?.(appId, 'sent')
        })
        .catch((err: unknown) => {
          if (isLarkSendPermissionError(err)) {
            this.deps.onSendOutcome?.(appId, 'missing_permission')
          }
          console.warn('[lark-bridge] direct turn-end delivery failed', err)
        })
    }
  }

  private scheduleRetry(appId: string): void {
    if (this.retryTimers.has(appId)) {
      return
    }
    const attempt = this.retryAttempts.get(appId) ?? 0
    this.retryAttempts.set(appId, attempt + 1)
    const delayMs = Math.min(OUTBOX_RETRY_MAX_MS, this.retryBaseMs * 2 ** attempt)
    const timer = setTimeout(() => {
      this.retryTimers.delete(appId)
      void this.drain(appId)
    }, delayMs)
    timer.unref?.()
    this.retryTimers.set(appId, timer)
  }
}
