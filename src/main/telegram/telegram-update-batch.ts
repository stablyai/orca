import type { TelegramUpdate } from './telegram-api-types'
import { hasTelegramAttachments } from './telegram-media'
import type { TelegramStateStore } from './telegram-state-store'

export function updateClaim(
  store: TelegramStateStore,
  id: string,
  now: number,
  deferredClaims?: string[]
) {
  return async (key: string) => {
    if (!deferredClaims) {
      return store.claimMessage(id, key, now)
    }
    if (await store.hasSeenMessage(id, key, now)) {
      return false
    }
    deferredClaims.push(key)
    return true
  }
}

export async function processTelegramBatch(
  updates: TelegramUpdate[],
  signal: AbortSignal,
  handle: (update: TelegramUpdate) => Promise<void>,
  confirm: (offset: number) => Promise<void>
): Promise<void> {
  // Serialize each downloading chat while unrelated updates in this poll can proceed.
  const downloads = new Map<number, Promise<void>>()
  let serial = Promise.resolve()
  const pending = updates.map((update) => {
    const chat = update.message?.chat.id
    if (
      chat !== undefined &&
      update.message &&
      (downloads.has(chat) || hasTelegramAttachments(update.message))
    ) {
      const work = (downloads.get(chat) ?? serial).then(() => handle(update))
      downloads.set(chat, work)
      return work
    }
    serial = serial.then(() => handle(update))
    return serial
  })
  // Telegram confirms a contiguous prefix, even when handlers finish out of order.
  try {
    for (const [i, work] of pending.entries()) {
      await work
      if (signal.aborted) {
        break
      }
      await confirm(updates[i]!.update_id + 1)
    }
  } finally {
    await Promise.allSettled(pending)
  }
}

export function abortableDelay(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return Promise.resolve()
  }
  return new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      resolve()
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

// Keep one-shot topic hints and buffered context across retries of this poll response.
export async function dispatchTelegramMessage(
  run: () => Promise<void>,
  media: boolean,
  signal: AbortSignal,
  warn: (error: unknown) => void
): Promise<boolean> {
  if (!media) {
    await run()
    return true
  }
  for (let n = 1; n <= 3 && !signal.aborted; n++) {
    try {
      await run()
      return true
    } catch (error) {
      warn(error)
      if (n < 3) {
        await abortableDelay(100 * n, signal)
      }
    }
  }
  return false
}
