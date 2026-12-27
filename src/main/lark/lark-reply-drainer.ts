// Drains filled Feishu/Lark rows from Orca's shared journal reply outbox with bounded backoff retry.
import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import type { ConversationEvent } from '../external-conversations/external-conversation-events'
import {
  leaveLineOutdated,
  notifyLocalLeaveLineTaken
} from '../external-conversations/external-conversation-leave-lines'
import {
  drainLocalReplies,
  localReplyText
} from '../external-conversations/local-connector-replies'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import { dropStaleBindingReplies } from '../local-connectors/disconnect-replies'
import { resolveLarkDeliveryTarget, type ActiveLarkTurnUi } from './lark-bridge-delivery'
import { isLarkQuotaExceededError } from './lark-http-transport'
import { larkReplyAccount, parseLarkConversationExternalId } from './lark-message-text'
import { LarkOutboxRetry } from './lark-outbox-retry'
import { larkRequests, notePagedAnswers } from './lark-own-answers'
import type { LarkReplyDrainerDeps } from './lark-reply-drainer-deps'
import { isLarkLastingRefusal, runLarkOutboxSend } from './lark-send-permission'
import type { LarkRestClient } from './lark-rest-client'
import { deletePendingStatusCard, releaseFoldedCard } from './lark-status-card-patch'
import { deliverDirectLarkTurnEnd, deliverLarkTurnReply } from './lark-status-card-updater'
import { keptCardOf } from './lark-unsent-cards'

const OUTBOX_PAGE_SIZE = 50
// A group's answer the monthly quota held back longer than this is no longer posted; it stays in the chat in Orca.
const HELD_REPLY_MAX_AGE_MS = 24 * 60 * 60_000

type FilledRow = JournalConnectorReplyRow & { fill: NonNullable<JournalConnectorReplyRow['fill']> }

export class LarkReplyDrainer {
  private readonly deps: LarkReplyDrainerDeps
  private readonly retry: LarkOutboxRetry
  private readonly running = new Map<string, Promise<void>>()
  private readonly again = new Set<string>()
  private readonly drainTokens = new Map<string, object>()

  constructor(deps: LarkReplyDrainerDeps) {
    this.deps = deps
    this.retry = new LarkOutboxRetry((appId) => void this.drain(appId), deps.retryBaseMs)
  }

  stop(): void {
    this.retry.stop()
    this.drainTokens.clear()
    this.again.clear()
  }

  clearApp(appId: string): void {
    this.retry.clearApp(appId)
    this.drainTokens.delete(appId)
    this.again.delete(appId)
    this.deps.stateStore.setQuotaHeld(appId, false)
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
    // While paused this pass only drops what waited too long; nothing is sent.
    const paused = this.pauseIfQuota(appId, client)
    const isHeld = paused || this.deps.stateStore.isQuotaHeld(appId)
    const account = larkReplyAccount(appId)
    const installationId = this.deps.getInstallationId?.(appId)
    const token = this.drainTokens.get(appId) ?? {}
    this.drainTokens.set(appId, token)
    // Page with a cursor so rows that keep failing don't hide the rows behind them.
    let after: string | null = null
    let hadFailure = false
    let onlyRefused = true
    let skippedBusy = false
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
          this.retry.schedule(appId)
        }
        return
      }
      await drainLocalReplies(
        journal,
        account,
        'lark',
        page,
        async (first, ids) => {
          const { externalId } = first.conversation
          if (this.deps.isBusy?.(externalId) || this.drainTokens.get(appId) !== token) {
            skippedBusy = true
            return false
          }
          const recall = () => this.deps.recallStatusCard(client, externalId, ids).catch(() => {})
          if (
            isHeld &&
            Date.now() - first.fill.filledAt > HELD_REPLY_MAX_AGE_MS &&
            this.isGroup(appId, externalId)
          ) {
            await releaseFoldedCard(
              this.deps.stateStore,
              appId,
              externalId,
              first.fill.answerDeliveryId
            )
            await recall()
            return true
          }
          return (
            !client.quotaPause?.() &&
            (leaveLineOutdated({ source: 'lark', externalId }, first) ||
              runLarkOutboxSend({
                appId,
                send: () => this.sendGroup(client, appId, first, ids),
                onSendOutcome: this.deps.onSendOutcome,
                cleanup: recall
              }))
          )
        },
        (error, first) => {
          if (isLarkQuotaExceededError(error)) {
            // Once more, now paused, to drop what waited too long.
            if (this.drainTokens.get(appId) === token) {
              this.again.add(appId)
            }
            return
          }
          hadFailure = true
          if (isLarkLastingRefusal(error)) {
            this.retry.noteRefused(appId, first.deliveryId)
          } else {
            onlyRefused = false
          }
          console.warn('[lark-bridge] reply delivery failed; will retry', { appId, error })
        },
        (first, ids) => {
          void this.deps.clearAckReactions?.(appId, ids)?.catch(() => undefined)
          notifyLocalLeaveLineTaken('lark', first.conversation.externalId, first.fill.turnStartedAt)
        }
      )
      if (this.drainTokens.get(appId) !== token || (!paused && this.pauseIfQuota(appId, client))) {
        return
      }
      if (pageLength < OUTBOX_PAGE_SIZE) {
        break
      }
    }
    if (paused) {
      return
    }
    if (this.drainTokens.get(appId) === token && this.deps.sweepOrphanStatusCards) {
      try {
        await this.deps.sweepOrphanStatusCards(journal, client, appId)
      } catch (error) {
        hadFailure = true
        onlyRefused = false
        console.warn('[lark-bridge] orphan status card sweep failed; will retry', { appId, error })
      }
    }
    if (this.drainTokens.get(appId) !== token || this.pauseIfQuota(appId, client)) {
      return
    }
    // A busy chat drains again when it is done, and its answers were held back too.
    if (!skippedBusy) {
      this.deps.stateStore.setQuotaHeld(appId, false)
    }
    if (hadFailure) {
      this.retry.schedule(appId, onlyRefused)
      return
    }
    this.retry.noteAllSent(appId)
  }

  private pauseIfQuota(appId: string, client: LarkRestClient): boolean {
    const delayMs = client.quotaPause?.()
    if (!delayMs) {
      return false
    }
    this.deps.stateStore.setQuotaHeld(appId, true)
    this.retry.arm(appId, Math.max(1, delayMs), this.deps.onQuotaResume)
    return true
  }

  private isGroup(appId: string, externalId: string): boolean {
    const { stateStore, getBotNameForApp } = this.deps
    return Boolean(
      resolveLarkDeliveryTarget(stateStore, getBotNameForApp, appId, externalId)?.isGroup
    )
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
      const containerId = parseLarkConversationExternalId(externalId)?.containerId
      const thread = stateStore.findThread(appId, { threadId: containerId })
      // The group refuses topics, so plain replies under the question carry the chat on.
      if (
        markdown !== null &&
        thread?.unopened &&
        this.deps.replyInThreadDisabled.has(`${appId}:${thread.chatId}`)
      ) {
        stateStore.upsertThread({ ...thread, unopened: undefined })
      }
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
}
