// Sends a turn's final answer: a card, text when Lark refuses the card, or a preview plus reply.md.
import { botLarkServiceName } from '../../shared/bot-types'
import { larkActionUuid } from './lark-action-refs'
import { withoutInlineCode } from './lark-answer-markdown'
import {
  deliverLarkCard,
  deliverLarkMessage,
  isLarkCardContentRefusal,
  isLarkTextRefusal,
  type LarkDeliveryTarget
} from './lark-bridge-delivery'
import { fillLarkWords, larkCardText } from './lark-card-words'
import { buildNoteCard, prepareAnswerDelivery, type LarkCard2 } from './lark-cards'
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
  checkpointFlushed?: boolean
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
  if (map.size > MAX_MAIN_CHAT_PROGRESS) {
    // Never evict entries that still need disk persistence; cap only flushed preview-only entries.
    for (const [candidateKey, candidate] of map) {
      if (map.size <= MAX_MAIN_CHAT_PROGRESS) {
        break
      }
      if (
        candidateKey !== key &&
        !candidate.awaitingFlush &&
        candidate.checkpointFlushed !== false
      ) {
        map.delete(candidateKey)
      }
    }
  }
}

export function recordMainChatPreviewSent(
  stateStore: LarkStateStore,
  key: string,
  preview: LarkAnswerPreviewState,
  checkpointFlushed = true
): void {
  setMainChatDeliveryProgress(stateStore, key, { preview, checkpointFlushed })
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

/** Runs deliverLarkAnswer with main-chat preview persistence, resume, and terminal-refusal binding flush. */
export async function deliverLarkAnswerWithMainChatDurability(
  stateStore: LarkStateStore,
  progressKey: string | undefined,
  isMainChat: boolean,
  run: (options: {
    resumePreview?: LarkAnswerPreviewState
    onPreviewSent: (preview: LarkAnswerPreviewState) => Promise<void>
  }) => Promise<string | undefined>,
  checkpoint?: { appId: string; threadId?: string; deliveryId?: string }
): Promise<string | undefined> {
  const canPersistPreview = Boolean(isMainChat && checkpoint?.threadId && checkpoint?.deliveryId)
  const persistedPreview = canPersistPreview
    ? stateStore.findThread(checkpoint!.appId, { threadId: checkpoint!.threadId })
        ?.pendingPreviews?.[checkpoint!.deliveryId!]
    : undefined
  const prior = progressKey ? getMainChatDeliveryProgress(stateStore, progressKey) : undefined
  const resumePreview = prior?.preview ?? persistedPreview
  let previewSent = Boolean(resumePreview)
  if (isMainChat && progressKey && prior?.preview && prior.checkpointFlushed === false) {
    await stateStore.flush({ throwOnError: true })
    recordMainChatPreviewSent(stateStore, progressKey, prior.preview, true)
  }
  const clearPersistedPreview = (): void => {
    if (canPersistPreview) {
      stateStore.setThreadPendingPreview(
        checkpoint!.appId,
        checkpoint!.threadId!,
        checkpoint!.deliveryId!,
        null
      )
    }
  }
  try {
    const sentId = await run({
      ...(resumePreview ? { resumePreview } : {}),
      onPreviewSent: async (preview) => {
        previewSent = true
        if (progressKey) {
          recordMainChatPreviewSent(stateStore, progressKey, preview, false)
        }
        if (canPersistPreview) {
          stateStore.setThreadPendingPreview(
            checkpoint!.appId,
            checkpoint!.threadId!,
            checkpoint!.deliveryId!,
            preview
          )
        }
        if (isMainChat) {
          // Persist the preview binding + checkpoint before posting the attachment so restart avoids re-sending it.
          await stateStore.flush({ throwOnError: Boolean(progressKey) })
          if (progressKey) {
            recordMainChatPreviewSent(stateStore, progressKey, preview, true)
          }
        }
      }
    })
    clearPersistedPreview()
    return sentId
  } catch (error) {
    if (isMainChat && previewSent) {
      if (progressKey && isLarkPermanentSendFailure(error)) {
        clearPersistedPreview()
      }
      await flushMainChatPreviewOnError(stateStore, progressKey, error)
    }
    throw error
  }
}

/**
 * Delivers a final answer card (or >24KB summary + reply.md); throws on failure so the outbox retries.
 * Words Lark refuses go once more without inline code, then a line says so. A refused id is unused, so
 * all forms share `options.uuid`: for the hour Lark remembers it, a retry or restart shows only one.
 */
export async function deliverLarkAnswer(
  client: LarkRestClient,
  target: LarkDeliveryTarget,
  answer: LarkMentionText & { tookMs?: number; botName?: string },
  options: {
    replyInThreadDisabled: Set<string>
    uuid?: string
    updateStatusCard?: (card: LarkCard2) => Promise<boolean>
    statusCardMessageId?: string
    resumePreview?: LarkAnswerPreviewState
    onPreviewSent?: (preview: LarkAnswerPreviewState) => Promise<void> | void
  }
): Promise<string | undefined> {
  const textOptions = { ...options, handlesTextRefusal: true }
  const partOptions = (part: 'card' | 'file') => ({
    ...options,
    uuid: options.uuid ? `${options.uuid}:${part}` : undefined
  })
  if (options.resumePreview) {
    await deliverLarkMessage(
      client,
      target,
      'file',
      { file_key: options.resumePreview.fileKey },
      partOptions('file')
    )
    return options.resumePreview.cardMessageId
  }
  const sendWords = async (words: typeof answer) => {
    const delivery = await prepareAnswerDelivery(words)
    const sendCard = async (card: LarkCard2, opts = textOptions) => {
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
        const text =
          delivery.mode === 'card' ? words.message : 'Full response attached as reply.md.'
        // Its own id: Lark wants a new one for new content, and a retry must not post twice.
        const uuid = larkActionUuid(opts.uuid, 'text')
        const sent = await deliverLarkMessage(client, target, 'text', { text }, { ...opts, uuid })
        return sent.messageId || undefined
      }
    }
    if (delivery.mode === 'card') {
      return { messageId: await sendCard(delivery.card) }
    }
    const { fileKey } = await client.uploadFile({
      fileName: delivery.fileName,
      fileType: 'stream',
      bytes: delivery.fileBytes
    })
    if (!fileKey) {
      throw new Error('Lark file upload returned no file key')
    }
    const cardOptions = { ...textOptions, ...partOptions('card') }
    return { messageId: await sendCard(delivery.summaryCard, cardOptions), fileKey }
  }
  const orRefused = (error: unknown): null => {
    if (!isLarkTextRefusal(error)) {
      throw error
    }
    return null
  }
  let sent = await sendWords(answer).catch(orRefused)
  const quoted = sent ? null : await withoutInlineCode(answer)
  if (quoted) {
    sent = await sendWords({ ...answer, ...quoted }).catch(orRefused)
  }
  if (!sent) {
    const app = botLarkServiceName(client)
    const line = larkCardText((words) => fillLarkWords(words.refusedAnswer, { app }))
    const lineOptions = { ...textOptions, updateStatusCard: undefined }
    await deliverLarkCard(client, target, buildNoteCard(line), lineOptions)
  } else if (sent.fileKey) {
    await options.onPreviewSent?.({ cardMessageId: sent.messageId, fileKey: sent.fileKey })
    const content = { file_key: sent.fileKey }
    await deliverLarkMessage(client, target, 'file', content, partOptions('file'))
  }
  return sent?.messageId
}
