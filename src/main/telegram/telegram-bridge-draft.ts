// Connects active Telegram turn slots to live assistant prose, tool activity previews, and turn-scoped draft Stop.
import { randomInt } from 'node:crypto'
import type { ConnectorPromptCards } from '../external-conversations/connector-prompt-cards'
import type { ConversationEvent } from '../external-conversations/external-conversation-events'
import type { ActivityEvent } from '../external-conversations/external-conversation-turn-activity'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import {
  isPrivateTelegramChatId,
  type TelegramRoutedCallback,
  type TelegramRoutedDraftStop
} from './telegram-addressing'
import type { TelegramBotApiClient } from './telegram-bot-api'
import { buildStopKeyboard, type PendingTelegramPrompt } from './telegram-bridge-delivery'
import type { TelegramTurnSlot, TelegramTurnUi } from './telegram-bridge-slots'
import { extractLiveAssistantProse, formatActivityDraftText } from './telegram-draft-preview'
import {
  executeTelegramCallback,
  executeTelegramDraftStop,
  type DraftStopEntry,
  type DraftStopSlotState
} from './telegram-draft-stop'
import { TelegramDraftBackoff, TelegramDraftStream } from './telegram-draft-stream'

const MAX_DRAFT_ID = 0x7fffffff

export type TelegramBridgeDraftControllerDeps = {
  turnUi: TelegramTurnUi
  seam: () => ExternalConversationSeam | null
  host: () => ExternalConversationHost
  getClient: (id: string) => TelegramBotApiClient | null
  now: () => number
  statusThrottleMs?: number
  draftThrottleMs?: number
}

export class TelegramBridgeDraftController {
  readonly draftIndex = new Map<number, DraftStopEntry>()
  readonly draftBackoff = new TelegramDraftBackoff()
  private readonly slotDrafts = new WeakMap<TelegramTurnSlot, DraftStopSlotState>()

  constructor(private readonly deps: TelegramBridgeDraftControllerDeps) {}

  private allocateDraftId(): number {
    for (;;) {
      const id = randomInt(1, MAX_DRAFT_ID)
      if (!this.draftIndex.has(id)) {
        return id
      }
    }
  }

  onSlotStart(slot: TelegramTurnSlot): void {
    const { client, target } = slot.meta
    if (
      !isPrivateTelegramChatId(target.chatId) ||
      this.draftBackoff.isBackedOff(target.telegramBotId, target.chatId, this.deps.now())
    ) {
      return
    }
    const draftId = this.allocateDraftId()
    const threadId = target.kind === 'topic' ? target.threadId : undefined
    const state: DraftStopSlotState = {
      draftId,
      draft: new TelegramDraftStream({
        client,
        chatId: target.chatId,
        draftId,
        messageThreadId: threadId,
        canStop: true,
        throttleMs: this.deps.draftThrottleMs,
        now: this.deps.now,
        isBackedOff: () =>
          this.draftBackoff.isBackedOff(target.telegramBotId, target.chatId, this.deps.now()),
        onDisabled: () => {
          state.unwatchLiveText?.()
          state.unwatchLiveText = undefined
        },
        onError: (error) => {
          this.draftBackoff.recordFailure(
            target.telegramBotId,
            target.chatId,
            error,
            this.deps.now()
          )
        }
      })
    }
    this.slotDrafts.set(slot, state)
    this.draftIndex.set(draftId, {
      telegramBotId: target.telegramBotId,
      chatId: target.chatId,
      externalId: slot.externalId,
      slot
    })
  }

  onSlotStop(slot: TelegramTurnSlot): void {
    const state = this.slotDrafts.get(slot)
    if (!state) {
      return
    }
    this.draftIndex.delete(state.draftId)
    state.unwatchLiveText?.()
    state.unwatchLiveText = undefined
    void state.draft.stop()
  }

  clearBot(id?: string): void {
    this.draftBackoff.clearBot(id)
  }

  prepareSeamEvent(externalId: string, event: ConversationEvent): Promise<void> | null {
    if (event.kind === 'turn-started') {
      this.handleTurnStarted(externalId, event)
    } else if (event.kind === 'turn-ended') {
      return this.stopDraftForTurn(externalId, event.turnId)
    }
    return null
  }

  private readActiveHostTurnId(externalId: string): string | undefined {
    const linked = this.deps.seam()?.linkedChat?.({ source: 'telegram', externalId })
    const chat = this.deps.host().chat?.current()
    return linked?.sessionId
      ? (chat?.publishedWork?.(linked.sessionId)?.activeTurn?.turnId ?? undefined)
      : undefined
  }

  private handleTurnStarted(
    externalId: string,
    event: { at: number; paneKey: string; deliveryId?: string; adopted?: true }
  ): void {
    // Never stream live prose for locally-adopted non-Telegram turns.
    if (event.adopted) {
      return
    }
    const queue = this.deps.turnUi.turns.get(externalId)
    if (!queue?.length) {
      return
    }
    const seam = this.deps.seam()
    const linked = seam?.linkedChat?.({ source: 'telegram', externalId })
    const deliveryId =
      event.deliveryId ??
      (linked?.sessionId
        ? seam?.turnAnswerDeliveryId?.(this.deps.host().chat, linked.sessionId)
        : undefined)
    // Require explicit delivery provenance — never bind an unrelated slot by queue position.
    if (!deliveryId) {
      return
    }
    const slot = queue.find((s) => s.active && s.deliveryIds.includes(deliveryId))
    if (!slot) {
      return
    }
    let state = this.slotDrafts.get(slot)
    if (state && state.draftTurnId !== undefined && state.draftTurnId !== event.at) {
      this.onSlotStop(slot)
      this.slotDrafts.delete(slot)
      this.onSlotStart(slot)
      state = this.slotDrafts.get(slot)
    }
    if (!state) {
      return
    }
    state.draftTurnId = event.at
    state.paneKey = event.paneKey
    state.hostTurnId ??= this.readActiveHostTurnId(externalId)
    this.watchSlot(externalId, slot, state)
  }

  private ownsBoundTurn(
    externalId: string,
    slot: TelegramTurnSlot,
    state: DraftStopSlotState
  ): boolean {
    if (!slot.active || state.draftTurnId === undefined) {
      return false
    }
    const seam = this.deps.seam()
    if (seam?.replyTarget && state.paneKey) {
      const current = seam.replyTarget(state.paneKey)
      return Boolean(
        current &&
        current.turnId === state.draftTurnId &&
        current.key.source === 'telegram' &&
        current.key.externalId === externalId
      )
    }
    return true
  }

  private watchSlot(externalId: string, slot: TelegramTurnSlot, state: DraftStopSlotState): void {
    if (
      !slot.active ||
      state.draftTurnId === undefined ||
      state.unwatchLiveText ||
      state.draft.isDisabled
    ) {
      return
    }
    const linked = this.deps.seam()?.linkedChat?.({ source: 'telegram', externalId })
    const chat = this.deps.host().chat?.current()
    if (!linked?.sessionId || !chat?.observeLiveText) {
      return
    }
    state.unwatchLiveText = chat.observeLiveText(linked.sessionId, (items) => {
      if (!this.ownsBoundTurn(externalId, slot, state) || state.draft.isDisabled) {
        return
      }
      state.hostTurnId ??= chat.publishedWork?.(linked.sessionId)?.activeTurn?.turnId ?? undefined
      const prose = extractLiveAssistantProse(items)
      if (!prose || (prose.itemId === state.lastLiveItemId && prose.text === state.lastLiveText)) {
        return
      }
      state.lastLiveItemId = prose.itemId
      state.lastLiveText = prose.text
      state.draft.update(prose.text)
    })
  }

  private findBoundDraft(
    externalId: string,
    turnId: number
  ): { slot: TelegramTurnSlot; state: DraftStopSlotState } | undefined {
    for (const slot of this.deps.turnUi.turns.get(externalId) ?? []) {
      const state = this.slotDrafts.get(slot)
      if (state?.draftTurnId === turnId) {
        return { slot, state }
      }
    }
    return undefined
  }

  /** Streams to a bound draft slot (or its own fallback), else falls through to turnUi status edit. */
  async handleActivity(externalId: string, event: ActivityEvent): Promise<void> {
    // Only match an explicitly delivery-bound draft slot; never claim an unbound slot on activity.
    const found = this.findBoundDraft(externalId, event.turnId)
    if (!found) {
      await this.deps.turnUi.handleActivity(
        externalId,
        event.text || 'Working on it…',
        event.turnId
      )
      return
    }
    const { slot, state } = found
    state.paneKey ??= event.paneKey
    state.hostTurnId ??= this.readActiveHostTurnId(externalId)
    if (!state.draft.isDisabled) {
      this.watchSlot(externalId, slot, state)
      const preview = formatActivityDraftText(event)
      if (preview) {
        state.draft.update(preview)
      }
      return
    }
    const now = this.deps.now()
    if (slot.statusRef && now - slot.lastUpdatedAt >= (this.deps.statusThrottleMs ?? 3_000)) {
      slot.lastUpdatedAt = now
      await slot.meta.client
        .editMessageText({
          ...slot.statusRef,
          text: event.text || 'Working on it…',
          replyMarkup: buildStopKeyboard(slot.stopToken)
        })
        .catch(() => undefined)
    }
  }

  private stopDraftForTurn(externalId: string, turnId: number | null | undefined): Promise<void> {
    const found = typeof turnId === 'number' ? this.findBoundDraft(externalId, turnId) : undefined
    if (!found) {
      return Promise.resolve()
    }
    this.draftIndex.delete(found.state.draftId)
    return this.stopState(found.state)
  }

  private stopState(state: DraftStopSlotState): Promise<void> {
    state.unwatchLiveText?.()
    state.unwatchLiveText = undefined
    return state.draft.stop()
  }

  handleCallback(
    cb: TelegramRoutedCallback,
    prompts: ConnectorPromptCards<PendingTelegramPrompt>,
    answering: Set<string>
  ): Promise<void> {
    return executeTelegramCallback({
      ...this.deps,
      cb,
      prompts,
      answering,
      draftIndex: this.draftIndex,
      slotDrafts: this.slotDrafts,
      stopState: (state) => this.stopState(state)
    })
  }

  handleStop(stop: TelegramRoutedDraftStop): Promise<void> {
    return executeTelegramDraftStop({
      stop,
      draftIndex: this.draftIndex,
      slotDrafts: this.slotDrafts,
      seam: this.deps.seam,
      host: this.deps.host,
      getClient: this.deps.getClient,
      ownsBoundTurn: (extId, slot, state) => this.ownsBoundTurn(extId, slot, state),
      readActiveHostTurnId: (extId) => this.readActiveHostTurnId(extId),
      stopState: (state) => this.stopState(state)
    })
  }
}
