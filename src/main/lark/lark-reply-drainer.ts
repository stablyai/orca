import { readLarkOwnerDmContainer } from './lark-owner-dm-key'
import { withLarkOutboundGuard, LarkOwnerRouteRevoked } from './lark-outbound-guard'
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
import { deletePendingStatusCard } from './lark-status-card-patch'
import { deliverDirectLarkTurnEnd, deliverLarkTurnReply } from './lark-status-card-updater'
import { keptCardOf } from './lark-unsent-cards'

const defaultReplyAccount = larkReplyAccount
const OUTBOX_PAGE_SIZE = 50

type FilledRow = JournalConnectorReplyRow & { fill: NonNullable<JournalConnectorReplyRow['fill']> }

export class LarkReplyDrainer {
  private readonly deps: LarkReplyDrainerDeps
  private readonly retry: LarkOutboxRetry
  private readonly running = new Map<string, Promise<void>>()
  private readonly again = new Set<string>()
  private readonly drainTokens = new Map<string, object>()
  /** Apps whose replies the monthly quota holds back, until the first drain after the pause. */
  private readonly held = new Set<string>()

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
        const wasHeld = this.held.has(appId)
        const ordinary = await this.drainApp(journal, appId)
        const keepHeld = this.held.has(appId)
        if (wasHeld) {
          this.held.add(appId)
        }
        const owner = await this.drainApp(journal, appId, (id) => `lark-owner-dm:${id}`)
        if (ordinary?.hadFailure || owner?.hadFailure) {
          this.retry.schedule(
            appId,
            ordinary?.onlyRefused !== false && owner?.onlyRefused !== false
          )
        } else if (ordinary && owner) {
          this.retry.noteAllSent(appId)
        }
        if (keepHeld) {
          this.held.add(appId)
        }
      } while (this.again.has(appId))
    })().finally(() => {
      this.running.delete(appId)
    })
    this.running.set(appId, run)
    return run
  }

  private async drainApp(
    journal: ConnectorReplyJournal,
    appId: string,
    larkReplyAccount = defaultReplyAccount
  ): Promise<{ hadFailure: boolean; onlyRefused: boolean } | undefined> {
    if (this.deps.connectionCurrent?.(appId) === false) {
      return
    }
    const client = this.deps.getClient(appId)
    if (!client || this.pauseIfQuota(appId, client)) {
      return
    }
    const account = larkReplyAccount(appId)
    if (account.startsWith('lark-owner-dm:') && this.deps.ownerDmReady?.(appId) === false) {
      return
    }
    const installationId = this.deps.getInstallationId?.(appId)
    const token = this.drainTokens.get(appId) ?? {}
    this.drainTokens.set(appId, token)
    // Page with a cursor so rows that keep failing don't hide the rows behind them.
    let after: string | null = null
    let hadFailure = false
    let onlyRefused = true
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
        if (
          !filtered ||
          this.drainTokens.get(appId) !== token ||
          this.deps.connectionCurrent?.(appId) === false
        ) {
          return
        }
        const ready = filtered.filter((row) => {
          const parsed = parseLarkConversationExternalId(row.conversation.externalId)
          return (
            this.deps.ownerDmReady?.(appId) !== false ||
            !parsed ||
            !readLarkOwnerDmContainer(parsed.containerId)
          )
        })
        const revoked = ready.filter(
          (row) => this.deps.conversationAllowed?.(row.conversation.externalId) === false
        )
        if (revoked.length) {
          await journal.sent(revoked.map(({ account, deliveryId }) => ({ account, deliveryId })))
        }
        page = ready.filter(
          (row) => this.deps.conversationAllowed?.(row.conversation.externalId) !== false
        )
      } catch (error) {
        console.warn('[lark-bridge] could not read reply outbox', error)
        return this.drainTokens.get(appId) === token
          ? { hadFailure: true, onlyRefused: false }
          : undefined
      }
      await drainLocalReplies(
        journal,
        account,
        'lark',
        page,
        async (first, ids) =>
          !(client.quotaPause?.() || this.deps.isBusy?.(first.conversation.externalId)) &&
          this.drainTokens.get(appId) === token &&
          (leaveLineOutdated(
            { source: 'lark', externalId: first.conversation.externalId },
            first
          ) ||
            runLarkOutboxSend({
              appId,
              send: () => this.sendGroup(client, appId, first, ids),
              onSendOutcome: this.deps.onSendOutcome,
              cleanup: () =>
                this.deps
                  .recallStatusCard(client, first.conversation.externalId, ids)
                  .catch(() => {})
            })),
        (error, first) => {
          if (isLarkQuotaExceededError(error)) {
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
        onlyRefused = false
        console.warn('[lark-bridge] orphan status card sweep failed; will retry', { appId, error })
      }
    }
    if (this.drainTokens.get(appId) !== token || this.pauseIfQuota(appId, client)) {
      return
    }
    return { hadFailure, onlyRefused }
  }

  private pauseIfQuota(appId: string, client: LarkRestClient): boolean {
    const delayMs = client.quotaPause?.()
    if (!delayMs) {
      return false
    }
    this.retry.arm(appId, Math.max(1, delayMs), this.deps.onQuotaResume)
    return true
  }

  private async sendGroup(
    client: LarkRestClient,
    appId: string,
    row: FilledRow,
    deliveryIds: readonly string[]
  ): Promise<boolean> {
    return withLarkOutboundGuard(
      () =>
        this.deps.connectionCurrent?.(appId) !== false &&
        this.deps.conversationAllowed?.(row.conversation.externalId) !== false,
      () => this.sendAllowedGroup(client, appId, row, deliveryIds)
    )
  }

  private async sendAllowedGroup(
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
      if (this.deps.connectionCurrent?.(appId) === false) {
        throw new LarkOwnerRouteRevoked()
      }
      if (this.deps.conversationAllowed?.(externalId) === false) {
        return false
      }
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
