// The avatar runs in flight, and who is watching them. Runs live here, outside React, so a spinner on any
// bot's picture follows its run whether or not a picker is open.
import { useSyncExternalStore } from 'react'
import { botRefKey, type BotRef } from '@/lib/bot-hosts'
import type { Request } from './avatar-generation-request-apply'

export const requests = new Map<string, Request>()
const listeners = new Set<() => void>()

export function notify(): void {
  for (const listener of listeners) {
    listener()
  }
}

export function finish(request: Request): void {
  if (requests.get(request.id) === request) {
    requests.delete(request.id)
    notify()
  }
}

/** 'saving' once the picture is made and its upload has begun, which can't be taken back. */
function botPictureState(key: string): 'idle' | 'stoppable' | 'saving' {
  let state: 'idle' | 'stoppable' | 'saving' = 'idle'
  for (const request of requests.values()) {
    if (request.owner.kind === 'bot' && botRefKey(request.owner.ref) === key) {
      if (request.status !== 'applying') {
        return 'stoppable'
      }
      state = 'saving'
    }
  }
  return state
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Whether a picture is being made for the bot, from any picker in this window, open or closed. */
export function useBotPictureGenerating(bot: BotRef): boolean {
  const key = botRefKey(bot)
  return useSyncExternalStore(subscribe, () => botPictureState(key) !== 'idle')
}

/** Whether that picture can still be stopped: not once its upload has begun. */
export function useBotPictureStoppable(bot: BotRef): boolean {
  const key = botRefKey(bot)
  return useSyncExternalStore(subscribe, () => botPictureState(key) === 'stoppable')
}
