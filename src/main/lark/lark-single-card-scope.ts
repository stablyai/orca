import type { LarkRoutedMessage } from './lark-router-types'
import { LARK_WORKING_STATUS_TEXT } from './lark-progress-cards'
import { parseLarkConversationExternalId } from './lark-message-text'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkPendingStatusCard } from './lark-state-codec'
import type { LarkStateStore } from './lark-state-store'

export function isSingleCardApp(appId: string): boolean {
  return (
    process.env.ORCA_LARK_SINGLE_CARD_ENABLED === '1' &&
    Boolean(
      process.env.ORCA_LARK_SINGLE_CARD_BOT_ID &&
      process.env.ORCA_LARK_SINGLE_CARD_APP_ID &&
      process.env.ORCA_LARK_SINGLE_CARD_CHAT_ID
    ) &&
    appId === process.env.ORCA_LARK_SINGLE_CARD_APP_ID
  )
}

export function isSingleCardGroup(appId: string, chatId: string): boolean {
  return isSingleCardApp(appId) && chatId === process.env.ORCA_LARK_SINGLE_CARD_CHAT_ID
}

// 重启后按已保存的话题核对归属，不能只看旧卡上的标记。
export function isSingleCardStatus(store: LarkStateStore, card?: LarkPendingStatusCard): boolean {
  if (!card?.singleCard || !isSingleCardApp(card.appId)) {
    return false
  }
  const parsed = parseLarkConversationExternalId(card.externalId)
  if (parsed?.appId !== card.appId) {
    return false
  }
  const thread = store.findThread(card.appId, { threadId: parsed.containerId })
  return (
    thread !== null &&
    thread.chatId === process.env.ORCA_LARK_SINGLE_CARD_CHAT_ID &&
    thread.botId === process.env.ORCA_LARK_SINGLE_CARD_BOT_ID
  )
}

// 同一机器人客户端只上传一次，首卡并发共用请求，拒绝上传时沿用标准图标。
const images = new WeakMap<LarkRestClient, Promise<string | undefined>>()
function singleCardLoadingImage(
  client: LarkRestClient,
  chatId: string
): Promise<string | undefined> | undefined {
  if (!isSingleCardGroup(client.appId, chatId)) {
    return
  }
  let image = images.get(client)
  if (!image) {
    image = client
      .uploadImage({ fileName: 'loading.gif', bytes: Buffer.from(loadingGif, 'base64') })
      .then(({ imageKey }) => imageKey || undefined)
      .catch(() => {
        console.warn('[lark] single-card loading image upload failed')
        return undefined
      })
    images.set(client, image)
  }
  return image
}

// 64×64，12 帧。使用 GIF89a 文件头匹配循环和帧延时扩展。
const loadingGif =
  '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'

// 先持久化提及占位，响应丢失时重试原卡也不再次提及。
export async function reserveSingleCardMention(store: LarkStateStore, card: LarkPendingStatusCard) {
  if (
    card.singleCardNotified ||
    card.deliveryIds.length !== 1 ||
    !card.singleCardAsker ||
    !/^ou_[A-Za-z0-9_-]+$/.test(card.singleCardAsker)
  ) {
    return []
  }
  card.singleCardNotified = true
  store.upsertPendingStatusCard(card)
  try {
    await store.flush({ throwOnError: true })
  } catch (error) {
    // 写盘失败时还没有发出提及，允许下一次交付重新预留。
    delete card.singleCardNotified
    store.upsertPendingStatusCard(card)
    throw error
  }
  return [{ tag: 'markdown', content: `<at id=${card.singleCardAsker}></at>` }]
}

export async function initialLarkStatus(
  client: LarkRestClient | null,
  singleCard: boolean | undefined,
  chatId: string
) {
  if (!singleCard || !client) {
    return { statusText: LARK_WORKING_STATUS_TEXT }
  }
  return { statusText: 'Thinking…', loadingImage: await singleCardLoadingImage(client, chatId) }
}

export function shouldUseSingleCard(routed: LarkRoutedMessage): boolean {
  return (
    routed.isGroup &&
    routed.mentionedBot === true &&
    routed.bot.id === process.env.ORCA_LARK_SINGLE_CARD_BOT_ID &&
    isSingleCardGroup(routed.app.appId, routed.event.chatId)
  )
}
