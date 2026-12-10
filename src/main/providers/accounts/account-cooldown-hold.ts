import { subscriptionSpentUntil } from '../../../shared/agent-accounts/next-account-in-order'
import { overageCarriesTurns } from '../../../shared/agent-usage/rate-limits/rate-limit-spent-windows'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { ModelUsageWindow } from '../../../shared/agent-session/options/model-fallback/chat-model-fallback'
import {
  accountCooldownUntil,
  type AccountCooldown
} from '../../../shared/settings/account-cooldown-record'
import { STALE_THRESHOLD_MS } from '../../rate-limits/service/service-types'

/** A reading taken after the cut, still fresh, that shows room in the walled windows. One that
 *  lacks the walled model window says nothing of it. */
function freshRoomAfter(
  reading: ProviderRateLimits | null,
  at: number,
  window: ModelUsageWindow | undefined,
  now: number
): boolean {
  return (
    reading?.status === 'ok' &&
    reading.updatedAt > at &&
    now - reading.updatedAt <= STALE_THRESHOLD_MS &&
    (!window || Boolean(reading[window])) &&
    subscriptionSpentUntil(reading, window, now) === undefined
  )
}

/** Whether a saved cooldown still holds a login back from chats on `modelWindow`'s model. One cut
 *  on a model's own window holds only chats on that model; a newer cooldown ends early once a fresh
 *  reading taken after its cut shows room. The older bare-number form holds every chat to its end. */
export function accountCooldownHolds(
  entry: AccountCooldown | undefined,
  modelWindow: ModelUsageWindow | undefined,
  reading: ProviderRateLimits | null,
  now: number
): boolean {
  if (accountCooldownUntil(entry) <= now) {
    return false
  }
  if (typeof entry !== 'object') {
    return true
  }
  if (entry.window !== undefined && entry.window !== modelWindow) {
    return false
  }
  return !freshRoomAfter(reading, entry.at, entry.window, now)
}

/** What a login has no room for: every model (`'all'`, a cooldown on its shared windows), or at
 *  most the chat's own (`'model'`, a wall on that model's window or a spent reading), where the
 *  fallback model may still run on the login's shared room. */
export function accountRoomSpent(
  entry: AccountCooldown | undefined,
  modelWindow: ModelUsageWindow | undefined,
  reading: ProviderRateLimits | null,
  now: number
): 'all' | 'model' | undefined {
  if (accountCooldownHolds(entry, modelWindow, reading, now)) {
    return typeof entry === 'object' && entry.window ? 'model' : 'all'
  }
  return subscriptionSpentUntil(reading, modelWindow, now) !== undefined ? 'model' : undefined
}

/** The window a cut walled: the chats' own model window when the login's fresh reading shows that
 *  window spent and its shared windows with room; otherwise none (every chat waits). */
export function cutUsageWindow(
  reading: ProviderRateLimits | null,
  modelWindow: ModelUsageWindow | undefined,
  now: number
): ModelUsageWindow | undefined {
  return modelWindow &&
    reading?.status === 'ok' &&
    now - reading.updatedAt <= STALE_THRESHOLD_MS &&
    subscriptionSpentUntil(reading, undefined, now) === undefined &&
    subscriptionSpentUntil(reading, modelWindow, now) !== undefined
    ? modelWindow
    : undefined
}

/** The cap a login's fresh reading already shows for chats on `modelWindow`'s model, with its reset
 *  when known. Null for a stale reading, for room, and while paid overage carries the turns. */
export function readingAtCap(
  reading: ProviderRateLimits | null,
  modelWindow: ModelUsageWindow | undefined,
  now: number
): { resetsAt?: number } | null {
  if (
    !reading ||
    now - reading.updatedAt > STALE_THRESHOLD_MS ||
    overageCarriesTurns(reading.extraUsage)
  ) {
    return null
  }
  const until = subscriptionSpentUntil(reading, modelWindow, now)
  return until === undefined ? null : until === null ? {} : { resetsAt: until }
}

/** A switch result's note of the window the cut walled on the current login, when it was one. */
export type WalledWindow = { cutWindow?: ModelUsageWindow }
export function cutWindowFound(
  reading: ProviderRateLimits | null,
  modelWindow: ModelUsageWindow | undefined,
  now: number
): WalledWindow {
  const cutWindow = cutUsageWindow(reading, modelWindow, now)
  return cutWindow ? { cutWindow } : {}
}
