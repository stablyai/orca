import { useSyncExternalStore } from 'react'
import type { Bot } from '../../../../../shared/bot-types'
import type { Worktree } from '../../../../../shared/worktree/types'

export type MoveToChatRequest = {
  key: number
  bot: Bot
  worktree: Worktree
  returnFocus: HTMLElement | null
  fallbackFocus: HTMLElement | null
}

let request: MoveToChatRequest | null = null
let opened = 0
const listeners = new Set<() => void>()

function publish(next: MoveToChatRequest | null): void {
  request = next
  for (const listener of listeners) {
    listener()
  }
}

export function openMoveToChat(value: Omit<MoveToChatRequest, 'key'>): void {
  publish({ ...value, key: ++opened })
}

export function closeMoveToChat(): void {
  publish(null)
}

export function useMoveToChatRequest(): MoveToChatRequest | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => request
  )
}
