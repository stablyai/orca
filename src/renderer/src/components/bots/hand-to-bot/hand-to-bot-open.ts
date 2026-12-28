// The workspace Hand to bot is open for, from its card's menu; the flow is mounted once, outside the card,
// so it outlives the card leaving Projects when the workspace moves under the bot.
import { useSyncExternalStore } from 'react'
import type { Worktree } from '../../../../../shared/worktree/types'
import { createListenerSet } from '../../../../../shared/collections/listener-set'

/** The clicked row itself, since a workspace id can repeat across computers; `key` remounts the flow
 *  when the same workspace is handed again. */
export type HandToBotRequest = { worktree: Worktree; key: number }

let request: HandToBotRequest | null = null
let opened = 0
const listeners = createListenerSet()

function publish(next: HandToBotRequest | null): void {
  request = next
  listeners.notify()
}

export function openHandToBot(worktree: Worktree): void {
  opened += 1
  publish({ worktree, key: opened })
}

export function closeHandToBot(): void {
  publish(null)
}

export function useHandToBotRequest(): HandToBotRequest | null {
  return useSyncExternalStore(listeners.subscribe, () => request)
}
