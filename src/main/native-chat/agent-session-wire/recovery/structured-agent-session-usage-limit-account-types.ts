import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'

export type UsageLimitAccountUsage = {
  key: string
  read: () => ProviderRateLimits | null
  refresh: (notWithinMs?: number, since?: number) => boolean
}

export type UsageLimitAccountScope = {
  scope: string
  /** A scoped destination cannot borrow the old account's reset when its own quota is unknown. */
  requireFreshReading?: true
  accountLabel?: string
  account?: UsageLimitAccountUsage
  bootstrap?: (notWithinMs?: number) => boolean
}

export type UsageLimitAccountVerdict = {
  resetsAt: number
  unknownReset: boolean
  awaitingReading: boolean
  awaitingRoom: boolean
  /** A room reading, rather than a reset time, made this cut eligible. */
  releasedByRoom: boolean
  /** The saved account the chat moved to, out of quota until `resetsAt`; '' when it has no name. */
  limitedAccount?: string
}
