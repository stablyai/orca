import { isFableModel } from '#shared/agent-accounts/next-account-in-order'
import { getProviderDisplayName } from '#shared/agent-usage/display/usage-provider-windows'
import type { UsageLimitWarningAction } from '#shared/native-chat/settings/native-chat-usage-limit-warning'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'

const FIVE_HOURS = 300

export type NearlySpentUsageLimit = {
  kind: 'session' | 'weekly' | 'fableWeekly' | 'monthly'
  name: string
  percentLeft: number
  resetsAt: number
}

/** Limits with at most `percentLeft` remaining, tightest first, the spent ones included. One with no
 *  known reset can't be waited out. */
export function nearlySpentUsageLimits(
  limits: ProviderRateLimits,
  percentLeft: number,
  now: number,
  model?: string
): NearlySpentUsageLimit[] {
  const provider = getProviderDisplayName(limits.provider)
  const windows = [
    {
      kind: 'session' as const,
      label: limits.session?.windowMinutes === FIVE_HOURS ? '5-hour' : 'session',
      window: limits.session
    },
    { kind: 'weekly' as const, label: 'weekly', window: limits.weekly },
    {
      kind: 'fableWeekly' as const,
      label: 'weekly Fable',
      window: model && isFableModel(model) ? limits.fableWeekly : null
    },
    { kind: 'monthly' as const, label: 'monthly', window: limits.monthly }
  ]
  return windows
    .flatMap(({ kind, label, window }) => {
      const left = window ? Math.max(0, 100 - window.usedPercent) : 100
      return window?.resetsAt && window.resetsAt > now && left <= percentLeft
        ? [{ kind, name: `${provider} ${label}`, percentLeft: left, resetsAt: window.resetsAt }]
        : []
    })
    .sort((a, b) => a.percentLeft - b.percentLeft)
}

const RESET_CLOCK: Intl.DateTimeFormatOptions = {
  weekday: 'short',
  hour: 'numeric',
  minute: '2-digit',
  timeZoneName: 'short'
}

const ASKS: Record<UsageLimitWarningAction, string> = {
  'keep-going':
    "Save your place now: leave the files in a working state and post a short status with what's done, what's next and anything half-finished. Then carry on as planned, without rushing or stopping early. Only avoid starting something long that couldn't be picked up again later.",
  // Asked more softly, agents often did all the rest of the task instead of stopping.
  stop: "Stop at the next clean point: complete or undo only the step you're on, leave the files in a working state, and stop any subagents and background work you started. Don't start the next step, even if what's left looks quick: it's meant to wait. Then post a short status with what's done and what's left, and end your turn. Orca will ask you to continue after the limit resets."
}

export function usageLimitWarningMessage(
  limits: readonly NearlySpentUsageLimit[],
  action: UsageLimitWarningAction
): string {
  const each = limits.map(({ name, percentLeft, resetsAt }) => {
    const left = percentLeft < 1 ? 'less than 1%' : `about ${Math.round(percentLeft)}%`
    const resets = new Date(resetsAt).toLocaleString('en-US', RESET_CLOCK)
    return `${left} of the ${name} limit is left. It resets ${resets}.`
  })
  return `Automatic notice from Orca: ${each.join(' Also, ')} ${ASKS[action]}`
}

export const USAGE_LIMIT_RESET_CONTINUE_MESSAGE =
  'Automatic notice from Orca: the usage limit has reset. Continue with what you listed as left, after checking whether the files changed meanwhile. If nothing was left, say so and stop.'
