// Notice throttle (500ms min gap) and hidden-tab deferral for an open bot item view,
// while preserving immediate reads for mount, retry, assignee move, and rereadBotItemView.
import { track } from '@/diagnostics/telemetry/telemetry'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import type { BotItem, BotItemEvent } from '../../../../../shared/bots/items/bot-items'
import { mergeBotItemEvents } from '../../../../../shared/bots/items/bot-item-merge'
import { readRuntimeRpcErrorCode } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-error-code'
import { RUNTIME_RPC_REPLY_TOO_LARGE_CODE } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-staged-reply'
import type { RemoteOutcomeRendererCounterKey as CounterKey } from '../../../../../shared/telemetry/schemas/telemetry-remote-outcomes-event-schemas'
import { onBotDocumentVisibilityChange } from '../core/bot-visibility-listener'

const ITEM_VIEW_MIN_READ_GAP_MS = 500

export type BotItemViewScheduler = {
  schedule: (immediate: boolean) => void
  isAgainQueued: () => boolean
  dispose: () => void
}

export function createBotItemViewScheduler(runRead: () => Promise<void>): BotItemViewScheduler {
  let live = true
  let running = false
  let again = false
  let againImmediate = false
  let missedWhileHidden = false
  let lastStartedAt = 0
  let timer: ReturnType<typeof setTimeout> | null = null

  const clearTimer = (): void => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }

  const execute = async (): Promise<void> => {
    if (!live || running) {
      return
    }
    running = true
    missedWhileHidden = false
    lastStartedAt = Date.now()
    await runRead()
    running = false
    if (again && live) {
      const immediate = againImmediate
      again = false
      againImmediate = false
      schedule(immediate)
    }
  }

  const schedule = (immediate: boolean): void => {
    if (!live) {
      return
    }
    if (!immediate && document.visibilityState !== 'visible') {
      missedWhileHidden = true
      return
    }
    if (running) {
      again = true
      againImmediate ||= immediate
      return
    }
    if (immediate) {
      clearTimer()
      void execute()
      return
    }
    const wait = lastStartedAt + ITEM_VIEW_MIN_READ_GAP_MS - Date.now()
    if (wait > 0) {
      if (timer === null) {
        timer = setTimeout(() => {
          timer = null
          if (!live) {
            return
          }
          if (document.visibilityState !== 'visible') {
            missedWhileHidden = true
          } else {
            void execute()
          }
        }, wait)
      }
      return
    }
    clearTimer()
    void execute()
  }

  const stopVisibility = onBotDocumentVisibilityChange(() => {
    if (missedWhileHidden && document.visibilityState === 'visible') {
      missedWhileHidden = false
      schedule(true)
    }
  })

  return {
    schedule,
    isAgainQueued: () => again || missedWhileHidden,
    dispose: () => {
      live = false
      clearTimer()
      stopVisibility()
    }
  }
}

export type BotItemShowOutcomeKey = Extract<CounterKey, `bot_item_show_${string}`>
type BotItemShowErrorKey = Exclude<
  BotItemShowOutcomeKey,
  'bot_item_show_ok' | 'bot_item_show_worker_deadline'
>

const BOT_ITEM_SHOW_ABORT_CODES = new Set(['aborted', 'cancelled', 'canceled'])
const BOT_ITEM_SHOW_ERROR_MAP: Record<string, BotItemShowErrorKey> = {
  runtime_timeout: 'bot_item_show_timeout',
  timeout: 'bot_item_show_timeout',
  ETIMEDOUT: 'bot_item_show_timeout',
  [RUNTIME_RPC_REPLY_TOO_LARGE_CODE]: 'bot_item_show_reply_too_large',
  runtime_manually_disconnected: 'bot_item_show_disconnected',
  disconnected: 'bot_item_show_disconnected',
  runtime_disconnected: 'bot_item_show_disconnected',
  remote_runtime_unavailable: 'bot_item_show_unavailable',
  remote_runtime_busy: 'bot_item_show_busy',
  items_unavailable: 'bot_item_show_unavailable',
  runtime_unavailable: 'bot_item_show_unavailable',
  unavailable: 'bot_item_show_unavailable',
  runtime_environment_changed: 'bot_item_show_unavailable',
  not_found: 'bot_item_show_not_found',
  forbidden: 'bot_item_show_forbidden',
  unauthorized: 'bot_item_show_forbidden'
}
const BOT_ITEM_SHOW_ERROR_CODES = [
  ...BOT_ITEM_SHOW_ABORT_CODES,
  ...Object.keys(BOT_ITEM_SHOW_ERROR_MAP)
]

export function classifyBotItemShowError(error: unknown): BotItemShowErrorKey | null {
  if (
    error instanceof Error &&
    (error.name === 'AbortError' || error.name === 'RuntimeConnectionChangedBeforeSendError')
  ) {
    return null
  }
  const code = readRuntimeRpcErrorCode(error, BOT_ITEM_SHOW_ERROR_CODES)
  if (code && BOT_ITEM_SHOW_ABORT_CODES.has(code)) {
    return null
  }
  return code && Object.hasOwn(BOT_ITEM_SHOW_ERROR_MAP, code)
    ? BOT_ITEM_SHOW_ERROR_MAP[code]!
    : 'bot_item_show_rpc_error'
}

export function recordBotItemShow(hostId: string, key: BotItemShowOutcomeKey | null): void {
  if (hostId !== 'local' && key) {
    track('remote_outcome_observed', { key })
  }
}

/** A re-read that changed nothing keeps the shown state, so the open item doesn't redraw. */
export function withBotItemViewChanges<T extends { item: BotItem; events: BotItemEvent[] }>(
  prev: T | null,
  item: BotItem,
  added: BotItemEvent[]
): T | null {
  if (!prev) {
    return prev
  }
  const events = added.length > 0 ? mergeBotItemEvents(prev.events, added) : prev.events
  const sameItem = JSON.stringify(item) === JSON.stringify(prev.item)
  if (sameItem && events.length === prev.events.length) {
    return prev
  }
  return { ...prev, item: sameItem ? prev.item : item, events }
}

export function isBotItemGone(error: unknown): boolean {
  return error instanceof RuntimeRpcCallError && error.code === 'not_found'
}
