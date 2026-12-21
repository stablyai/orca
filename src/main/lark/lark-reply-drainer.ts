import type { LarkReplyDrainerDeps } from './lark-reply-drainer-types'
export type { LarkReplyDrainerDeps }
// Drains filled Feishu/Lark rows from Orca's shared journal reply outbox with bounded backoff retry.
import { SingleCardHandoffs } from './lark-single-card-handoffs'
import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import type { ConversationEvent } from '../external-conversations/external-conversation-events'
import {
  drainLocalReplies,
  localReplyText
} from '../external-conversations/local-connector-replies'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import { resolveLarkDeliveryTarget, type ActiveLarkTurnUi } from './lark-bridge-delivery'
import { isLarkQuotaExceededError } from './lark-http-transport'
import { larkReplyAccount } from './lark-message-text'
import { runLarkOutboxSend } from './lark-send-permission'
import type { LarkRestClient } from './lark-rest-client'
import { retrySingleCardReplies } from './lark-single-card-reply'
import { deletePendingStatusCard } from './lark-status-card-patch'
import { deliverDirectLarkTurnEnd, deliverLarkTurnReply } from './lark-status-card-updater'

const OUTBOX_PAGE_SIZE = 50
const OUTBOX_RETRY_BASE_MS = 1_000
const OUTBOX_RETRY_MAX_MS = 30_000

export type FilledRow = JournalConnectorReplyRow & {
  fill: NonNullable<JournalConnectorReplyRow['fill']>
}

export class LarkReplyDrainer {
  private readonly deps: LarkReplyDrainerDeps
  private readonly retryBaseMs: number
  private readonly running = new Map<string, Promise<void>>()
  private readonly handoffs: SingleCardHandoffs
  private readonly again = new Set<string>()
  private readonly retryTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly retryAttempts = new Map<string, number>()
  private readonly drainTokens = new Map<string, object>()

  constructor(deps: LarkReplyDrainerDeps) {
    this.deps = deps
    this.handoffs = new SingleCardHandoffs(deps, (id) => this.scheduleRetry(id))
    this.retryBaseMs = deps.retryBaseMs ?? OUTBOX_RETRY_BASE_MS
  }

  stop(): void {
    this.handoffs.stop()
    this.retryTimers.forEach((timer) => clearTimeout(timer))
    ;[this.drainTokens, this.again, this.retryTimers, this.retryAttempts].forEach((m) => m.clear())
  }

  clearApp(appId: string): void {
    this.handoffs.stop(appId)
    clearTimeout(this.retryTimers.get(appId))
    ;[this.drainTokens, this.again, this.retryTimers, this.retryAttempts].forEach((m) =>
      m.delete(appId)
    )
  }

  async drain(onlyAppId?: string): Promise<void> {
    const journal = this.deps.replyJournal?.() ?? null
    const appIds = onlyAppId ? [onlyAppId] : this.deps.listConnectedAppIds()
    await Promise.all(appIds.map((appId) => this.drainAppSingleFlight(journal, appId)))
  }

  private drainAppSingleFlight(
    journal: ConnectorReplyJournal | null,
    appId: string
  ): Promise<void> {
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

  private async drainApp(journal: ConnectorReplyJournal | null, appId: string): Promise<void> {
    const client = this.deps.getClient(appId)
    if (!client || this.pauseIfQuota(appId, client)) {
      return
    }
    const account = larkReplyAccount(appId)
    const token = this.drainTokens.get(appId) ?? {}
    this.drainTokens.set(appId, token)
    let hadFailure = await retrySingleCardReplies(
      this.deps,
      client,
      appId,
      () => this.drainTokens.get(appId) !== token,
      () => this.pauseIfQuota(appId, client)
    )
    if (hadFailure === null || this.drainTokens.get(appId) !== token) {
      return
    }
    if (journal) {
      this.handoffs.resume(appId)
      // Page with a cursor so rows that keep failing don't hide the rows behind them.
      let after: string | null = null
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
            !client.quotaPause?.() &&
            this.drainTokens.get(appId) === token &&
            runLarkOutboxSend({
              appId,
              send: () => this.sendGroup(client, appId, first, ids, token),
              onSendOutcome: this.deps.onSendOutcome,
              cleanup: async () => {
                await this.deps
                  .recallStatusCard(client, first.conversation.externalId, ids)
                  .catch(() => {})
              }
            }),
          (error) => {
            if (isLarkQuotaExceededError(error)) {
              return
            }
            hadFailure = true
            console.warn('[lark-bridge] reply delivery failed; will retry', { appId, error })
          },
          (_first, ids) => {
            void this.deps.clearAckReactions?.(appId, ids)?.catch(() => undefined)
          }
        )
        if (this.drainTokens.get(appId) !== token || this.pauseIfQuota(appId, client)) {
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
          console.warn('[lark-bridge] orphan status card sweep failed; will retry', {
            appId,
            error
          })
        }
      }
      if (this.drainTokens.get(appId) !== token || this.pauseIfQuota(appId, client)) {
        return
      }
    }
    if (hadFailure) {
      this.scheduleRetry(appId)
      return
    }
    this.retryAttempts.delete(appId)
  }

  private pauseIfQuota(appId: string, client: LarkRestClient): boolean {
    const delayMs = client.quotaPause?.()
    if (!delayMs) {
      return false
    }
    clearTimeout(this.retryTimers.get(appId))
    this.armTimer(appId, Math.max(1, delayMs), this.deps.onQuotaResume)
    return true
  }

  private async sendGroup(
    client: LarkRestClient,
    appId: string,
    row: FilledRow,
    deliveryIds: readonly string[],
    token: object
  ): Promise<boolean> {
    const { answerDeliveryId, turnStartedAt } = row.fill
    const { externalId } = row.conversation
    const { stateStore, getBotNameForApp, claimStatusCard } = this.deps
    const markdown = localReplyText(row.fill, getBotNameForApp(appId))
    const target =
      markdown !== null
        ? resolveLarkDeliveryTarget(stateStore, getBotNameForApp, appId, externalId)
        : null
    if (markdown === null || !target) {
      await this.deps.recallStatusCard(client, externalId, deliveryIds)
      return false
    }
    const claimed = claimStatusCard
      ? await claimStatusCard(client, externalId, deliveryIds, answerDeliveryId, turnStartedAt)
      : (await this.deps.recallStatusCard(client, externalId, deliveryIds), undefined)
    try {
      const root = claimed?.singleCard ? await this.handoffs.findRoot(row) : undefined
      await deliverLarkTurnReply({
        client,
        stateStore,
        appId,
        target,
        fill: row.fill,
        handoffRoot: root,
        markdown,
        replyInThreadDisabled: this.deps.replyInThreadDisabled,
        claimed
      })
      if (root && this.drainTokens.get(appId) === token) {
        this.handoffs.resume(appId)
      }
      return true
    } finally {
      claimed?.release()
    }
  }

  /** Settles an active status card on turn end, drains the outbox, and falls back through the same reply delivery path when unjournalled. */
  async handleTurnEnded(
    appId: string,
    event: Extract<ConversationEvent, { kind: 'turn-ended' }>,
    ended: ActiveLarkTurnUi | undefined,
    nowMs: number
  ): Promise<void> {
    const { stateStore, getBotNameForApp, replyInThreadDisabled } = this.deps
    const client = this.deps.getClient(appId)
    const journal = this.deps.replyJournal?.()
    if (!client) {
      return
    }
    if (event.stateOnly) {
      if (ended) {
        if (ended.statusMessageId) {
          if (journal) {
            void this.drain(ended.appId)
          } else {
            const cardId = ended.statusMessageId
            ended.statusMessageId = undefined
            await deletePendingStatusCard(client, stateStore, ended.appId, cardId)
          }
        }
        if (!journal) {
          void this.deps.clearAckReactions?.(appId, ended.deliveryIds)?.catch(() => undefined)
        }
      } else if (journal) {
        await this.drain(appId)
      }
      return
    }
    const id = ended?.statusMessageId
    const token = this.drainTokens.get(appId) ?? {}
    this.drainTokens.set(appId, token)
    try {
      await deliverDirectLarkTurnEnd({
        client,
        stateStore,
        getBotNameForApp,
        replyInThreadDisabled,
        appId,
        event,
        ended,
        nowMs,
        onSendOutcome: this.deps.onSendOutcome,
        clearAckReactions: this.deps.clearAckReactions,
        drainOutbox: journal ? () => this.drain(appId) : undefined
      })
    } catch (error) {
      const saved = id && stateStore.getPendingStatusCard(appId, id)
      if (
        !saved ||
        (saved.pendingFinal === undefined &&
          !saved.singleCardReplies?.some(
            (r) => r.pending && r.ids.some((i) => ended?.partialIds?.includes(i))
          ))
      ) {
        throw error
      }
      await stateStore.flush({ throwOnError: true })
      if (this.drainTokens.get(appId) === token) {
        this.scheduleRetry(appId)
      }
    }
  }

  private scheduleRetry(appId: string): void {
    if (this.retryTimers.has(appId)) {
      return
    }
    const attempt = this.retryAttempts.get(appId) ?? 0
    this.retryAttempts.set(appId, attempt + 1)
    this.armTimer(appId, Math.min(OUTBOX_RETRY_MAX_MS, this.retryBaseMs * 2 ** attempt))
  }

  private armTimer(appId: string, delayMs: number, onFire?: () => void): void {
    const timer = setTimeout(() => {
      this.retryTimers.delete(appId)
      onFire?.()
      void this.drain(appId)
    }, delayMs)
    timer.unref?.()
    this.retryTimers.set(appId, timer)
  }
}
