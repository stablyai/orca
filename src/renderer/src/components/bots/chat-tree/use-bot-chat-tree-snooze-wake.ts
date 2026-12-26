import { useEffect, useState } from 'react'
import type { BotRef } from '@/lib/bot-hosts'
import type { BotChatTreeRead } from '../../../../../shared/bots/chat-tree/bot-chat-tree'
import type { BotHostRead } from '../hosts/bot-host-read-store'
import { onBotDocumentVisibilityChange } from '../core/bot-visibility-listener'

const MAX_TIMER_MS = 2 ** 31 - 1
const SNOOZE_WAKE_MARGIN_MS = 50
const SNOOZE_RETRY_BASE_MS = 1000
const SNOOZE_RETRY_MAX_MS = 30_000

function retryDelayMs(attempt: number): number {
  return Math.min(SNOOZE_RETRY_BASE_MS * 2 ** Math.min(attempt - 1, 5), SNOOZE_RETRY_MAX_MS)
}

/** Re-reads `bots.chatTree` when the earliest snoozed Needs you item reaches its wake deadline. */
export function useBotChatTreeSnoozeWake(
  chatTreeRead: BotHostRead<BotChatTreeRead>,
  hostId: BotRef['hostId'] | null,
  botId: string | null,
  read: Pick<BotChatTreeRead, 'itemNeedsYouWakeAt' | 'itemNeedsYouWakeInMs'> | null,
  receivedAt: number | undefined
): void {
  const wakeAt = read?.itemNeedsYouWakeAt
  const wakeInMs = read?.itemNeedsYouWakeInMs
  const hasWake = wakeInMs !== undefined || wakeAt !== undefined
  const [retry, setRetry] = useState<{
    wakeAt: number | undefined
    wakeInMs: number | undefined
    receivedAt: number | undefined
    tick: number
  } | null>(null)
  const [chunkTick, setChunkTick] = useState(0)
  const retryTick =
    hasWake &&
    retry !== null &&
    retry.wakeAt === wakeAt &&
    retry.wakeInMs === wakeInMs &&
    retry.receivedAt === receivedAt
      ? retry.tick
      : 0

  useEffect(() => {
    if (!hostId || !botId || !hasWake) {
      return
    }
    const ref: BotRef = { hostId, id: botId }
    const observedAt = receivedAt ?? Date.now()
    // Prefer host-computed remaining ms so remote-host clock skew never shifts the wake deadline.
    const localDeadline = wakeInMs !== undefined ? observedAt + Math.max(wakeInMs, 0) : wakeAt
    if (localDeadline === undefined) {
      return
    }
    let deferred = false
    let disposed = false

    const bumpRetry = (): void => {
      if (disposed) {
        return
      }
      setRetry((prev) => ({
        wakeAt,
        wakeInMs,
        receivedAt,
        tick:
          prev !== null &&
          prev.wakeAt === wakeAt &&
          prev.wakeInMs === wakeInMs &&
          prev.receivedAt === receivedAt
            ? prev.tick + 1
            : 1
      }))
    }

    const triggerWake = (): void => {
      if (disposed) {
        return
      }
      if (document.visibilityState !== 'visible') {
        deferred = true
        chatTreeRead.noteMissed(ref)
        return
      }
      void chatTreeRead
        .requestSettled(ref, undefined, undefined, { background: true })
        .then((settled) => {
          if (disposed) {
            return
          }
          if (!settled.ok) {
            bumpRetry()
            return
          }
          const next = settled.value
          if (next.itemNeedsYouWakeAt === wakeAt && next.itemNeedsYouWakeInMs === wakeInMs) {
            bumpRetry()
          }
        })
    }

    const remaining =
      retryTick > 0
        ? retryDelayMs(retryTick)
        : Math.max(localDeadline - Date.now(), 0) + SNOOZE_WAKE_MARGIN_MS
    const delay = Math.min(remaining, MAX_TIMER_MS)
    const timer = setTimeout(() => {
      if (disposed) {
        return
      }
      if (retryTick === 0 && Date.now() < localDeadline) {
        setChunkTick((prev) => prev + 1)
        return
      }
      triggerWake()
    }, delay)
    const stopVisibility = onBotDocumentVisibilityChange(() => {
      if (deferred && document.visibilityState === 'visible') {
        deferred = false
        triggerWake()
      }
    })

    return () => {
      disposed = true
      clearTimeout(timer)
      stopVisibility()
    }
  }, [chatTreeRead, hostId, botId, hasWake, wakeAt, wakeInMs, receivedAt, retryTick, chunkTick])
}
