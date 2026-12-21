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
import { queueCardWrite } from './lark-status-card-patch'

export class SingleCardHandoffs {
  private readonly singleCardWatches = new Map<string, AbortController>()
  constructor(
    private readonly deps: LarkReplyDrainerDeps,
    private readonly retry: (appId: string) => void
  ) {}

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
          this.followSingleCard(card, card.singleCardRoot)
        }
        for (const reply of card.singleCardReplies ?? []) {
          if (reply.root) {
            this.followSingleCard(card, reply.root, reply.id)
          }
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

  private followSingleCard(
    card: LarkPendingStatusCard,
    singleCardRoot: string,
    partialId?: string
  ): void {
    const { stateStore, getClient, getBotNameForApp, readSingleCardProgress } = this.deps
    const { appId, externalId, messageId } = card
    const key = `${appId}:${messageId}:${singleCardRoot}`
    if (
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
          if (partialId) {
            current.singleCardReplies = current.singleCardReplies?.map((r) =>
              r.id === partialId ? { ...r, root: undefined } : r
            )
          } else {
            delete current.singleCardRoot
          }
          stateStore.upsertPendingStatusCard(current)
        } else if (controller.signal.reason === 'failed') {
          this.retry(appId)
        }
      },
      { once: true }
    )
    // 只更新本任务原卡，通知使用同一原话题，身份只取该卡首次授权事件。
    const update = (status: string, done: boolean) =>
      queueCardWrite(stateStore, appId, messageId, async () => {
        const client = getClient(appId)
        const current = stateStore.getPendingStatusCard(appId, messageId)
        if (
          !client ||
          this.deps.getSingleCardBotId?.(appId) !== process.env.ORCA_LARK_SINGLE_CARD_BOT_ID ||
          !current ||
          !isSingleCardStatus(stateStore, current)
        ) {
          controller.abort()
          return
        }
        const partial = current.singleCardReplies?.find((r) => r.id === partialId)
        if (
          controller.signal.aborted ||
          (partialId && !partial) ||
          !status ||
          status === (partial ? partial.text : current.singleCardStatus)
        ) {
          return
        }
        const mention = done && !partial ? await reserveSingleCardMention(stateStore, current) : []
        if (controller.signal.aborted) {
          return
        }
        const result = makeCard(mention)
        if (partial) {
          current.singleCardReplies = current.singleCardReplies?.map((r) =>
            r.id === partialId ? { ...r, text: status } : r
          )
        }
        appendSingleCardResults(result, current, partial ? current.singleCardStatus : status)
        await client.patchCardMessage(messageId, result)
        const latest = stateStore.getPendingStatusCard(appId, messageId)
        if (latest && !controller.signal.aborted) {
          if (partial) {
            latest.singleCardReplies = latest.singleCardReplies?.map((r) =>
              r.id === partialId ? { ...r, text: status } : r
            )
          } else {
            latest.singleCardStatus = status
          }
          stateStore.upsertPendingStatusCard(latest)
        }
      })
    void readSingleCardProgress(externalId, singleCardRoot, {
      controller,
      update
    }).catch(() => {
      controller.abort('failed')
      console.warn('[lark] single-card follow failed')
    })
  }
}
