import { useSyncExternalStore } from 'react'
import * as z from 'zod'

export const botDeleteReply = z.looseObject({
  deleted: z.literal(true),
  googleSetupCleanupUnconfirmed: z.boolean().optional()
})

// A deletion can outlive the session or WebView that sent it. Only an actual reply sets a warning.
const pending = new Set<string>()
const listeners = new Set<() => void>()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function rememberBotCleanupWarning(hostId: string): void {
  pending.add(hostId)
  listeners.forEach((notify) => notify())
}

export function usePendingBotCleanupWarning(hostId: string | undefined): boolean {
  return useSyncExternalStore(subscribe, () => !!hostId && pending.has(hostId))
}

export function takeBotCleanupWarning(hostId: string): boolean {
  const found = pending.delete(hostId)
  if (found) {
    listeners.forEach((notify) => notify())
  }
  return found
}
