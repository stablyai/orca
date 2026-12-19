// Executes turn-scoped Telegram native draft Stop updates with topic/hasSent/turnId validation and fallback notice.
import type { ConnectorPromptCards } from '../external-conversations/connector-prompt-cards'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import type { TelegramRoutedCallback, TelegramRoutedDraftStop } from './telegram-addressing'
import type { TelegramBotApiClient } from './telegram-bot-api'
import { resolveTelegramCallback, type PendingTelegramPrompt } from './telegram-bridge-delivery'
import type { TelegramTurnSlot, TelegramTurnUi } from './telegram-bridge-slots'
import type { TelegramDraftStream } from './telegram-draft-stream'

const STOP_UNCONFIRMED_NOTICE = "Couldn't confirm stopping this run — it may still be running."

export type DraftStopSlotState = {
  draftId: number
  draft: TelegramDraftStream
  draftTurnId?: number
  hostTurnId?: string
  paneKey?: string
  stopRetries?: number
  unwatchLiveText?: () => void
  lastLiveItemId?: string
  lastLiveText?: string
}

export type TelegramSlotHooks = {
  onSlotStart(slot: TelegramTurnSlot): void
  onSlotStop(slot: TelegramTurnSlot): void
}

export type DraftStopEntry = {
  telegramBotId: string
  chatId: number
  externalId: string
  slot: TelegramTurnSlot
}

export function executeTelegramCallback(params: {
  cb: TelegramRoutedCallback
  prompts: ConnectorPromptCards<PendingTelegramPrompt>
  answering: Set<string>
  turnUi: TelegramTurnUi
  draftIndex: Map<number, DraftStopEntry>
  slotDrafts: WeakMap<TelegramTurnSlot, DraftStopSlotState>
  seam: () => ExternalConversationSeam | null
  host: () => ExternalConversationHost
  getClient: (id: string) => TelegramBotApiClient | null
  stopState: (state: DraftStopSlotState) => Promise<void>
}): Promise<void> {
  const client = params.getClient(params.cb.botRef.telegramBotId)
  if (!client) {
    return Promise.resolve()
  }
  return resolveTelegramCallback({
    cb: params.cb,
    client,
    seam: params.seam(),
    host: params.host,
    resolveStop: (token) => params.turnUi.resolveStopByToken(token),
    onStopResult: (externalId, stopToken, res, stopTurnId) => {
      if (
        res.outcome !== 'accepted' &&
        !(res.outcome === 'refused' && res.reason === 'turn_not_running')
      ) {
        return
      }
      const slot = params.turnUi.turns.get(externalId)?.find((s) => s.stopToken === stopToken)
      const state = slot ? params.slotDrafts.get(slot) : undefined
      if (!state || state.draftTurnId !== stopTurnId) {
        return
      }
      params.draftIndex.delete(state.draftId)
      return params.stopState(state)
    },
    prompts: params.prompts,
    answering: params.answering
  })
}

export async function executeTelegramDraftStop(params: {
  stop: TelegramRoutedDraftStop
  draftIndex: Map<number, DraftStopEntry>
  slotDrafts: WeakMap<TelegramTurnSlot, DraftStopSlotState>
  seam: () => ExternalConversationSeam | null
  host: () => ExternalConversationHost
  getClient: (id: string) => TelegramBotApiClient | null
  ownsBoundTurn: (externalId: string, slot: TelegramTurnSlot, state: DraftStopSlotState) => boolean
  readActiveHostTurnId: (externalId: string) => string | undefined
  stopState: (state: DraftStopSlotState) => Promise<void>
}): Promise<void> {
  const { stop, draftIndex, slotDrafts } = params
  const entry = draftIndex.get(stop.draftId)
  const state = entry ? slotDrafts.get(entry.slot) : undefined
  if (
    !entry ||
    !state ||
    entry.telegramBotId !== stop.botRef.telegramBotId ||
    entry.chatId !== stop.chatId
  ) {
    return
  }
  const { target, replyToMessageId } = entry.slot.meta
  const expectedThreadId = target.kind === 'topic' ? target.threadId : undefined
  if (
    stop.messageThreadId !== expectedThreadId ||
    !state.draft.hasSent ||
    state.draftTurnId === undefined
  ) {
    return
  }
  const seam = params.seam()
  if (seam && !params.ownsBoundTurn(entry.externalId, entry.slot, state)) {
    draftIndex.delete(stop.draftId)
    if (state.draftId === stop.draftId) {
      await params.stopState(state)
    }
    return
  }
  const retry = state.stopRetries ?? 0
  const receiptId = `tg-draft-stop:${stop.botRef.telegramBotId}:${replyToMessageId}:${entry.slot.stopToken}:${stop.draftId}${retry > 0 ? `:${retry}` : ''}`
  let confirmed = false
  let alreadyStopped = false
  if (seam) {
    const hostTurnId = state.hostTurnId ?? params.readActiveHostTurnId(entry.externalId)
    const result = await seam.cancel(
      params.host(),
      { source: 'telegram', externalId: entry.externalId },
      receiptId,
      state.draftTurnId,
      hostTurnId
    )
    confirmed = result.outcome === 'accepted'
    alreadyStopped = result.outcome === 'refused' && result.reason === 'turn_not_running'
    if (!confirmed && !alreadyStopped) {
      state.stopRetries = retry + 1
    }
  }
  if (confirmed || alreadyStopped) {
    draftIndex.delete(stop.draftId)
    if (state.draftId === stop.draftId) {
      await params.stopState(state)
    }
    return
  }
  await params
    .getClient(stop.botRef.telegramBotId)
    ?.sendMessage({
      chatId: stop.chatId,
      text: STOP_UNCONFIRMED_NOTICE,
      messageThreadId: expectedThreadId
    })
    .catch(() => undefined)
}
