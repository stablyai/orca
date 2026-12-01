// Opening an item from outside the panel (a chat's item chip): that bot's Items tab shows it. The ask
// names its bot and is taken once, by that bot's panel, however often panels remount.
import { useEffect, useSyncExternalStore } from 'react'
import { botRefKey, type BotRef } from '@/lib/bot-hosts'
import { useAppStore } from '@/store'

type Request = { bot: string; uid: string; signal?: AbortSignal; retire: () => void }

let request: Request | null = null
const listeners = new Set<() => void>()

function announce(): void {
  listeners.forEach((listener) => listener())
}

export function openBotItem(bot: BotRef, uid: string, signal?: AbortSignal): void {
  if (signal?.aborted) {
    return
  }
  request?.retire()
  const retire = (): void => {
    signal?.removeEventListener('abort', abort)
    if (request === next) {
      request = null
    }
  }
  const abort = (): void => {
    const wasPending = request === next
    retire()
    if (wasPending) {
      announce()
    }
  }
  const next = { bot: botRefKey(bot), uid, signal, retire }
  request = next
  signal?.addEventListener('abort', abort, { once: true })
  useAppStore.getState().setRightSidebarTab('bot-activity')
  if (request === next) {
    useAppStore.getState().setRightSidebarOpen(true)
  }
  if (request === next) {
    announce()
  }
}

/** Whether `bot`'s panel is about to open straight into one item instead of showing its Items list. */
export function hasPendingBotItemOpenRequest(bot: BotRef): boolean {
  return request !== null && request.bot === botRefKey(bot)
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Takes the ask for an item of `bot`, once, and hands its uid to `open`. */
export function useBotItemOpenRequest(bot: BotRef, open: (uid: string) => void): void {
  const pending = useSyncExternalStore(subscribe, () => request)
  const key = botRefKey(bot)
  useEffect(() => {
    if (pending && pending.bot === key && request === pending) {
      pending.retire()
      announce()
      if (!pending.signal?.aborted && request === null) {
        open(pending.uid)
      }
    }
  }, [pending, key, open])
}
