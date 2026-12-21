import { appendSingleCardResults } from './lark-single-card-results'
import {
  isSingleCardApp,
  isSingleCardGroup,
  isSingleCardStatus,
  reserveSingleCardMention
} from './lark-single-card-scope'
import { agentJournalSubmissionKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import { makeCard } from './lark-progress-cards'
import type { LarkPendingStatusCard } from './lark-state-codec'

import { resolveLarkDeliveryTarget } from './lark-bridge-delivery'
import type { LarkReplyDrainerDeps, FilledRow } from './lark-reply-drainer'
import type { ClaimedLarkStatusCard } from './lark-status-cards'

export class SingleCardHandoffs {
  private readonly singleCardWatches = new Map<string, AbortController>()
  constructor(private readonly deps: LarkReplyDrainerDeps) {}

  stop(appId?: string) {
    for (const [key, controller] of this.singleCardWatches) {
      if (!appId || key.startsWith(`${appId}:`)) {
        controller.abort()
      }
    }
  }

  resume(appId: string) {
    // 重连仅恢复已绑定的任务，历史普通回复不补发。
    if (isSingleCardApp(appId)) {
      for (const card of this.deps.stateStore.listPendingStatusCards(appId)) {
        if (card.singleCardRoot) {
          this.followSingleCard(card)
        }
      }
    }
  }

  async findRoot(row: FilledRow) {
    const { externalId } = row.conversation
    // 先核对本轮交接，交接回执不能触发完成提及。
    const { readSingleCardProgress } = this.deps
    if (!row.messageId || row.fill.outcome !== 'answered' || !readSingleCardProgress) {
      return
    }
    const root = `${row.sessionId}:${agentJournalSubmissionKey(row.claimMessageId ?? row.messageId)}`
    const states = await readSingleCardProgress(externalId, root)
    return states.length ? root : undefined
  }

  async follow(appId: string, root: string, claimed: ClaimedLarkStatusCard) {
    const { stateStore } = this.deps
    const card = stateStore.getPendingStatusCard(appId, claimed.messageId)
    if (card?.patchConfirmed) {
      card.singleCardRoot = root
      stateStore.upsertPendingStatusCard(card)
      await stateStore.flush({ throwOnError: true })
      this.followSingleCard(card)
    }
  }

  private followSingleCard(card: LarkPendingStatusCard): void {
    const { stateStore, getClient, getBotNameForApp, readSingleCardProgress } = this.deps
    const { appId, externalId, messageId, singleCardRoot } = card
    const key = `${appId}:${messageId}`
    if (
      !singleCardRoot ||
      !readSingleCardProgress ||
      this.singleCardWatches.has(key) ||
      !isSingleCardStatus(stateStore, card) ||
      this.deps.getSingleCardBotId?.(appId) !== process.env.ORCA_LARK_SINGLE_CARD_BOT_ID
    ) {
      return
    }
    const target = resolveLarkDeliveryTarget(stateStore, getBotNameForApp, appId, externalId)
    if (!target?.isGroup || !isSingleCardGroup(appId, target.chatId) || !target.replyToMessageId) {
      return
    }
    const controller = new AbortController()
    this.singleCardWatches.set(key, controller)
    controller.signal.addEventListener(
      'abort',
      () => {
        this.singleCardWatches.delete(key)
        const current = stateStore.getPendingStatusCard(appId, messageId)
        if (controller.signal.reason === 'settled' && current) {
          delete current.singleCardRoot
          stateStore.upsertPendingStatusCard(current)
        }
      },
      { once: true }
    )
    // 只更新本任务原卡，通知使用同一原话题，身份只取该卡首次授权事件。
    const update = async (status: string, done: boolean) => {
      const client = getClient(appId)
      const current = stateStore.getPendingStatusCard(appId, messageId)
      if (
        !client ||
        this.deps.getSingleCardBotId?.(appId) !== process.env.ORCA_LARK_SINGLE_CARD_BOT_ID ||
        !current
      ) {
        controller.abort()
        return
      }
      if (controller.signal.aborted || !status || status === current.singleCardStatus) {
        return
      }
      const mention = done ? await reserveSingleCardMention(stateStore, current) : []
      if (controller.signal.aborted) {
        return
      }
      const result = makeCard(mention)
      appendSingleCardResults(result, current, status)
      await client.patchCardMessage(messageId, result)
      const latest = stateStore.getPendingStatusCard(appId, messageId)
      if (latest && !controller.signal.aborted) {
        stateStore.upsertPendingStatusCard({ ...latest, singleCardStatus: status })
      }
    }
    void readSingleCardProgress(externalId, singleCardRoot, {
      controller,
      update
    }).catch(() => {
      controller.abort()
      console.warn('[lark] single-card follow failed')
    })
  }
}
