import { useSyncExternalStore } from 'react'
import * as z from 'zod'

export const botDeleteReply = z.looseObject({
  deleted: z.literal(true),
  googleSetupCleanupUnconfirmed: z.boolean().optional()
})

/** What a deletion left behind: its Google setup, or chats in an agent, already in words. */
export type BotLeftover = { kind: 'google-setup' } | { kind: 'chats'; message: string }

// A deletion can outlive the session or WebView that sent it, and another may end before its line is shown.
const waiting = new Map<string, readonly BotLeftover[]>()
const listeners = new Set<() => void>()

function setWaiting(hostId: string, next: readonly BotLeftover[]): void {
  if (next.length > 0) {
    waiting.set(hostId, next)
  } else {
    waiting.delete(hostId)
  }
  listeners.forEach((notify) => notify())
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Each computer's lines, oldest first; its list takes one at a time once it is in view. */
export const botCleanupWarning = {
  remember: (hostId: string, leftover: BotLeftover): void =>
    setWaiting(hostId, [...(waiting.get(hostId) ?? []), leftover]),
  useNext: (hostId: string | undefined): BotLeftover | undefined =>
    useSyncExternalStore(subscribe, () => (hostId ? waiting.get(hostId)?.[0] : undefined)),
  /** False when it was already taken. */
  take: (hostId: string, leftover: BotLeftover): boolean => {
    const before = waiting.get(hostId) ?? []
    const after = before.filter((entry) => entry !== leftover)
    if (after.length === before.length) {
      return false
    }
    setWaiting(hostId, after)
    return true
  }
}
