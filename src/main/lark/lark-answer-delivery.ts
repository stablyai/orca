// Sends a turn's final answer: a card, text when Lark refuses the card, or a preview plus reply.md.
import { larkActionUuid } from './lark-action-refs'
import {
  deliverLarkCard,
  deliverLarkMessage,
  isLarkCardContentRefusal,
  type LarkDeliveryTarget
} from './lark-bridge-delivery'
import { prepareAnswerDelivery, type LarkCard2 } from './lark-cards'
import type { LarkMentionText } from './lark-mentions'
import type { LarkRestClient } from './lark-rest-client'
import { isLarkPermanentSendFailure } from './lark-send-permission'
import type { LarkStateStore } from './lark-state-store'

export type LarkAnswerPreviewState = {
  readonly cardMessageId?: string
  readonly fileKey: string
}

type MainChatDeliveryProgress = {
  preview?: LarkAnswerPreviewState
  awaitingFlush?: boolean
  terminalError?: unknown
}

const MAX_MAIN_CHAT_PROGRESS = 500
const mainChatDeliveryProgress = new WeakMap<
  LarkStateStore,
  Map<string, MainChatDeliveryProgress>
>()

function progressMapFor(stateStore: LarkStateStore): Map<string, MainChatDeliveryProgress> {
  let map = mainChatDeliveryProgress.get(stateStore)
  if (!map) {
    map = new Map()
    mainChatDeliveryProgress.set(stateStore, map)
  }
  return map
}

export function getMainChatDeliveryProgress(
  stateStore: LarkStateStore,
  key: string
): MainChatDeliveryProgress | undefined {
  return mainChatDeliveryProgress.get(stateStore)?.get(key)
}

function setMainChatDeliveryProgress(
  stateStore: LarkStateStore,
  key: string,
  entry: MainChatDeliveryProgress
): void {
  const map = progressMapFor(stateStore)
  map.delete(key)
  map.set(key, entry)
  while (map.size > MAX_MAIN_CHAT_PROGRESS) {
    map.delete(map.keys().next().value!)
  }
}

export function recordMainChatPreviewSent(
  stateStore: LarkStateStore,
  key: string,
  preview: LarkAnswerPreviewState
): void {
  setMainChatDeliveryProgress(stateStore, key, { preview })
}

export function clearMainChatDeliveryProgress(stateStore: LarkStateStore, key: string): void {
  mainChatDeliveryProgress.get(stateStore)?.delete(key)
}

/** Completes a pending main-chat flush without re-sending already-published Lark parts. */
export async function resumeMainChatDeliveryFlush(
  stateStore: LarkStateStore,
  key: string
): Promise<boolean> {
  const prior = getMainChatDeliveryProgress(stateStore, key)
  if (!prior?.awaitingFlush) {
    return false
  }
  await stateStore.flush({ throwOnError: true })
  clearMainChatDeliveryProgress(stateStore, key)
  if (prior.terminalError !== undefined) {
    throw prior.terminalError
  }
  return true
}

/** Persists main-chat reply bindings strictly for outbox rows so write errors trigger a flush-only retry. */
export async function flushMainChatDelivery(
  stateStore: LarkStateStore,
  progressKey: string | undefined
): Promise<void> {
  if (progressKey) {
    setMainChatDeliveryProgress(stateStore, progressKey, { awaitingFlush: true })
  }
  await stateStore.flush({ throwOnError: Boolean(progressKey) })
  if (progressKey) {
    clearMainChatDeliveryProgress(stateStore, progressKey)
  }
}

/** Persists an already-published main-chat preview before terminal refusal acknowledges the outbox row. */
export async function flushMainChatPreviewOnError(
  stateStore: LarkStateStore,
  progressKey: string | undefined,
  error: unknown
): Promise<void> {
  if (progressKey && isLarkPermanentSendFailure(error)) {
    setMainChatDeliveryProgress(stateStore, progressKey, {
      awaitingFlush: true,
      terminalError: error
    })
    await stateStore.flush({ throwOnError: true })
    clearMainChatDeliveryProgress(stateStore, progressKey)
    return
  }
  await stateStore.flush()
}

/** Runs deliverLarkAnswer with main-chat preview resume and terminal-refusal binding flush. */
export async function deliverLarkAnswerWithMainChatDurability(
  stateStore: LarkStateStore,
  progressKey: string | undefined,
  isMainChat: boolean,
  run: (options: {
    resumePreview?: LarkAnswerPreviewState
    onPreviewSent: (preview: LarkAnswerPreviewState) => void
  }) => Promise<string | undefined>
): Promise<string | undefined> {
  const prior = progressKey ? getMainChatDeliveryProgress(stateStore, progressKey) : undefined
  let previewSent = Boolean(prior?.preview)
  try {
    return await run({
      ...(prior?.preview ? { resumePreview: prior.preview } : {}),
      onPreviewSent: (preview) => {
        previewSent = true
        if (progressKey) {
          recordMainChatPreviewSent(stateStore, progressKey, preview)
        }
      }
    })
  } catch (error) {
    if (isMainChat && previewSent) {
      await flushMainChatPreviewOnError(stateStore, progressKey, error)
    }
    throw error
  }
}

/** Delivers a final answer card (or >24KB summary + reply.md); throws on failure so the outbox retries. */
export async function deliverLarkAnswer(
  client: LarkRestClient,
  target: LarkDeliveryTarget,
  answer: LarkMentionText & { footerText?: string },
  options: {
    replyInThreadDisabled: Set<string>
    uuid?: string
    updateStatusCard?: (card: LarkCard2) => Promise<boolean>
    statusCardMessageId?: string
    resumePreview?: LarkAnswerPreviewState
    onPreviewSent?: (preview: LarkAnswerPreviewState) => void
  }
): Promise<string | undefined> {
  const delivery = await prepareAnswerDelivery(answer)
  const sendCard = async (card: LarkCard2, opts = options) => {
    try {
      return await deliverLarkCard(client, target, card, opts)
    } catch (error) {
      if (!isLarkCardContentRefusal(error)) {
        throw error
      }
      console.warn('[lark-bridge] card refused; sending the reply as text', {
        appId: target.appId,
        error
      })
      const text = delivery.mode === 'card' ? answer.message : 'Full response attached as reply.md.'
      // Its own id: Lark wants a new one for new content, and a retry must not post twice.
      const uuid = larkActionUuid(opts.uuid, 'text')
      const sent = await deliverLarkMessage(client, target, 'text', { text }, { ...opts, uuid })
      return sent.messageId || undefined
    }
  }
  if (delivery.mode === 'card') {
    return sendCard(delivery.card)
  }
  const partOptions = (part: 'card' | 'file') => ({
    ...options,
    uuid: options.uuid ? `${options.uuid}:${part}` : undefined
  })
  let preview = options.resumePreview
  if (!preview) {
    const uploaded = await client.uploadFile({
      fileName: delivery.fileName,
      fileType: 'stream',
      bytes: delivery.fileBytes
    })
    if (!uploaded.fileKey) {
      throw new Error('Lark file upload returned no file key')
    }
    const cardMessageId = await sendCard(delivery.summaryCard, partOptions('card'))
    preview = { cardMessageId, fileKey: uploaded.fileKey }
    options.onPreviewSent?.(preview)
  }
  await deliverLarkMessage(
    client,
    target,
    'file',
    { file_key: preview.fileKey },
    partOptions('file')
  )
  return preview.cardMessageId
}
