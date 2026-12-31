import type {
  ProviderRateLimits,
  RateLimitWindow
} from '../agent-usage/rate-limits/rate-limit-types'
import { validResetAt } from '../agent-usage/rate-limits/rate-limit-reset-format'
import type { AccountQuotaDemand } from './next-account-in-order'

const HOUR_MS = 60 * 60_000
/** Below this an account would soon stop the chat again, so it waits behind the others. */
const LOW_LEFT_PERCENT = 20
/** Within a day, using the bigger plan first matters more than a few hours of deadline. */
const SAME_DEADLINE_MS = 24 * HOUR_MS
/** This close to its reset an account is about to be full again, so nothing is worth rushing. */
const ABOUT_TO_RESET_MS = HOUR_MS

type Limit = { left: number; resetsAt: number }

function currentLimit(window: RateLimitWindow | null | undefined, now: number): Limit[] {
  if (!window || !Number.isFinite(window.usedPercent)) {
    return []
  }
  const resetsAt = validResetAt(window.resetsAt) ?? Infinity
  // A window past its reset is full again, however old the reading is.
  return resetsAt <= now
    ? [{ left: 100, resetsAt: Infinity }]
    : [{ left: Math.min(100, Math.max(0, 100 - window.usedPercent)), resetsAt }]
}

/** "max_20x" is 20. An unknown size counts as the smallest, so it is never taken for a big plan. */
function planSize(planType: string | null | undefined): number {
  const plan = planType?.trim().toLowerCase() ?? ''
  return Number(/(\d+)x$/.exec(plan)?.[1] ?? (plan === 'max' ? 5 : 1))
}

function compareKeys(a: readonly number[], b: readonly number[]): number {
  const at = a.findIndex((value, index) => value !== b[index])
  return at === -1 ? 0 : a[at] < b[at] ? -1 : 1
}

/** Usage left when a week resets is lost, so the account whose week resets first goes first.
 *  Weeks resetting within a day of each other tie, and the bigger plan leads. Accounts with little
 *  left go last, the most usage first. Full ties keep the order given. */
export function accountsByWeeklyReset<T>(
  accounts: readonly T[],
  readingOf: (account: T) => ProviderRateLimits | null,
  demand: AccountQuotaDemand,
  now: number
): T[] {
  const ranked = accounts.map((account) => {
    const reading = readingOf(account)
    const fable =
      demand.provider === 'claude' && demand.scope !== 'ordinary' ? reading?.fableWeekly : null
    const longLimits = [reading?.weekly, reading?.monthly, fable].flatMap((window) =>
      currentLimit(window, now)
    )
    // The limit with the least left is the one that decides what can still be used.
    const tightest = longLimits.toSorted((a, b) =>
      compareKeys([a.left, a.resetsAt], [b.left, b.resetsAt])
    )[0]
    const limits = [...longLimits, ...currentLimit(reading?.session, now)]
    // An account never read isn't low, but goes after those known to have usage left.
    const left = limits.length > 0 ? Math.min(...limits.map((limit) => limit.left)) : 0
    const resetsAt = tightest?.resetsAt ?? Infinity
    return {
      account,
      left,
      low: limits.length > 0 && left < LOW_LEFT_PERCENT,
      size: planSize(reading?.planType),
      deadline: resetsAt - now < ABOUT_TO_RESET_MS ? Infinity : resetsAt
    }
  })

  const groupStarts: number[] = []
  for (const { deadline } of ranked
    .filter((entry) => !entry.low)
    .sort((a, b) => compareKeys([a.deadline], [b.deadline]))) {
    if (deadline - (groupStarts.at(-1) ?? -Infinity) > SAME_DEADLINE_MS) {
      groupStarts.push(deadline)
    }
  }
  const groupOf = (deadline: number) => groupStarts.findLastIndex((start) => start <= deadline)

  return ranked
    .map((entry) => ({
      account: entry.account,
      key: entry.low
        ? [1, -entry.left * entry.size, entry.deadline]
        : [0, groupOf(entry.deadline), -entry.size, entry.deadline, -entry.left]
    }))
    .sort((a, b) => compareKeys(a.key, b.key))
    .map(({ account }) => account)
}
