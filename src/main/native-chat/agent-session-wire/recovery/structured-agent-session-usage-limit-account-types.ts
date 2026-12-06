import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { AutomaticAccountSwitchProvider } from '../../../../shared/settings/host-owned-settings'
import type { AutomaticAccountSwitchResult } from '../../../providers/accounts/automatic-account-switch'
import type { HostAutomaticAccountSwitchRequest } from '../../../providers/accounts/automatic-antigravity-account-switch'

export type UsageLimitAccountSwitching = {
  automaticSwitchAfter?: (provider: AutomaticAccountSwitchProvider) => number
  automaticSwitchStateKey?: (provider: AutomaticAccountSwitchProvider, now: number) => string
  isAccountMutationIdle?: (provider: AutomaticAccountSwitchProvider) => boolean
  switchAccountAfterLimit?: (
    input: HostAutomaticAccountSwitchRequest
  ) => Promise<AutomaticAccountSwitchResult | undefined>
}

export type UsageLimitAccountUsage = {
  key: string
  read: () => ProviderRateLimits | null
  refresh: (notWithinMs?: number) => boolean
}

export type UsageLimitAccountScope = {
  scope: string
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
