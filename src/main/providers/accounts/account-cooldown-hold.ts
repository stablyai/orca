import { subscriptionSpentUntil } from '../../../shared/agent-accounts/next-account-in-order'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { ModelUsageWindow } from '../../../shared/agent-session/options/model-fallback/chat-model-fallback'
import {
  accountCooldownUntil,
  type AccountCooldown
} from '../../../shared/settings/account-cooldown-record'
import { STALE_THRESHOLD_MS } from '../../rate-limits/service/service-types'

/** A reading taken after the cut, still fresh, that shows room in the walled windows. */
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
