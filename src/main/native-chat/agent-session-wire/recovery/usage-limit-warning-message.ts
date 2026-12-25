import { isFableModel } from '../../../../shared/agent-accounts/next-account-in-order'
import { getProviderDisplayName } from '../../../../shared/agent-usage/display/usage-provider-windows'
import type { UsageLimitWarningAction } from '../../../../shared/native-chat/settings/native-chat-usage-limit-warning'
import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'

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
      const left = window ? Math.max(0, Math.round(100 - window.usedPercent)) : 100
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
  stop: "Finish up soon and cleanly: complete or undo the step you're on, leave the files in a working state, stop any subagents and background work you started, and start nothing new. It's fine to leave part of the task. Then post a short status with what's done and what's left, and end your turn. Orca will ask you to continue after the limit resets."
}

export function usageLimitWarningMessage(
  limit: NearlySpentUsageLimit,
  action: UsageLimitWarningAction
): string {
  const resets = new Date(limit.resetsAt).toLocaleString('en-US', RESET_CLOCK)
  return `Automatic notice from Orca: about ${limit.percentLeft}% of the ${limit.name} limit is left. It resets ${resets}. ${ASKS[action]}`
}

export const USAGE_LIMIT_RESET_CONTINUE_MESSAGE =
  'Automatic notice from Orca: the usage limit has reset. Continue with what you listed as left, after checking whether the files changed meanwhile. If nothing was left, say so and stop.'
