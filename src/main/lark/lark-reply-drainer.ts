// Drains filled Feishu/Lark rows from Orca's shared journal reply outbox with bounded backoff retry.
import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import type { ConversationEvent } from '../external-conversations/external-conversation-events'
import { notifyLocalLeaveLineTaken } from '../external-conversations/external-conversation-leave-lines'
import {
  drainLocalReplies,
  localReplyText
} from '../external-conversations/local-connector-replies'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import { dropStaleBindingReplies } from '../local-connectors/disconnect-replies'
import { resolveLarkDeliveryTarget, type ActiveLarkTurnUi } from './lark-bridge-delivery'
import { isLarkQuotaExceededError } from './lark-http-transport'
import { larkReplyAccount } from './lark-message-text'
import { larkRequests, notePagedAnswers } from './lark-own-answers'
import { runLarkOutboxSend, type LarkSendOutcome } from './lark-send-permission'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkStateStore } from './lark-state-store'
import { deletePendingStatusCard } from './lark-status-card-patch'
import { deliverDirectLarkTurnEnd, deliverLarkTurnReply } from './lark-status-card-updater'
import type { ClaimedLarkStatusCard } from './lark-status-cards'
import { keptCardOf } from './lark-unsent-cards'

const OUTBOX_PAGE_SIZE = 50
const OUTBOX_RETRY_BASE_MS = 1_000
const OUTBOX_RETRY_MAX_MS = 30_000

type FilledRow = JournalConnectorReplyRow & { fill: NonNullable<JournalConnectorReplyRow['fill']> }

export type LarkReplyDrainerDeps = {
  stateStore: LarkStateStore
  getClient: (appId: string) => LarkRestClient | null
  listConnectedAppIds: () => string[]
  getBotNameForApp: (appId: string) => string
  getInstallationId?: (appId: string) => string | undefined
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
  onQuotaResume?: () => void
  isBusy?: (externalId: string) => boolean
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
    if (!client || this.pauseIfQuota(appId, client)) {
      return
    }
    const account = larkReplyAccount(appId)
    const installationId = this.deps.getInstallationId?.(appId)
    const token = this.drainTokens.get(appId) ?? {}
    this.drainTokens.set(appId, token)
    // Page with a cursor so rows that keep failing don't hide the rows behind them.
    let after: string | null = null
    let hadFailure = false
    for (;;) {
      let page: JournalConnectorReplyRow[]
      let pageLength: number
      try {
        page = await journal.readOwed(account, after, OUTBOX_PAGE_SIZE)
        pageLength = page.length
        notePagedAnswers(page, after === null && pageLength < OUTBOX_PAGE_SIZE)
        after = page.at(-1)?.deliveryId ?? after
        const filtered = await dropStaleBindingReplies(
          journal,
          page,
          installationId,
          () =>
            this.drainTokens.get(appId) === token &&
            this.deps.getInstallationId?.(appId) === installationId
        )
        if (!filtered) {
          return
        }
        page = filtered
      } catch (error) {
        console.warn('[lark-bridge] could not read reply outbox', error)
        if (this.drainTokens.get(appId) === token) {
          this.scheduleRetry(appId)
        }
        return
      }
      await drainLocalReplies(
        journal,
        account,
        'lark',
        page,
        async (first, ids) =>
          !(client.quotaPause?.() || this.deps.isBusy?.(first.conversation.externalId)) &&
          this.drainTokens.get(appId) === token &&
          runLarkOutboxSend({
            appId,
            send: () => this.sendGroup(client, appId, first, ids),
            onSendOutcome: this.deps.onSendOutcome,
            cleanup: () =>
              this.deps.recallStatusCard(client, first.conversation.externalId, ids).catch(() => {})
          }),
        (error) => {
          if (isLarkQuotaExceededError(error)) {
            return
          }
          hadFailure = true
          console.warn('[lark-bridge] reply delivery failed; will retry', { appId, error })
        },
        (first, ids) => {
          void this.deps.clearAckReactions?.(appId, ids)?.catch(() => undefined)
          notifyLocalLeaveLineTaken('lark', first.conversation.externalId, first.fill.turnStartedAt)
        }
      )
      if (this.drainTokens.get(appId) !== token || this.pauseIfQuota(appId, client)) {
        return
      }
      if (pageLength < OUTBOX_PAGE_SIZE) {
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
    if (this.drainTokens.get(appId) !== token || this.pauseIfQuota(appId, client)) {
      return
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
    deliveryIds: readonly string[]
  ): Promise<boolean> {
    const { externalId } = row.conversation
    const { stateStore, getBotNameForApp } = this.deps
    const markdown = localReplyText(row.fill, getBotNameForApp(appId))
    const target = resolveLarkDeliveryTarget(stateStore, getBotNameForApp, appId, externalId)
    if (!target) {
      await this.deps.recallStatusCard(client, externalId, deliveryIds)
      return false
    }
    const claimed = this.deps.claimStatusCard
      ? await this.deps.claimStatusCard(client, externalId, deliveryIds, row.fill.answerDeliveryId)
      : (await this.deps.recallStatusCard(client, externalId, deliveryIds), undefined)
    if (markdown === null && !claimed && keptCardOf(stateStore, appId, externalId, deliveryIds)) {
      throw new Error('the status card could not be looked up')
    }
    try {
      await deliverLarkTurnReply({
        client,
        stateStore,
        appId,
        target,
        fill: row.fill,
        markdown,
        replyInThreadDisabled: this.deps.replyInThreadDisabled,
        claimed,
        requests: larkRequests(row, deliveryIds)
      })
      return markdown !== null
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
