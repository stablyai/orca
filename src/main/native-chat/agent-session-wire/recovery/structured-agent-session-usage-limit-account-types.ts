import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { ChatAccountRecovery } from '../../../../shared/agent-accounts/next-account-in-order'
import type { AutomaticAccountSwitchProvider } from '../../../../shared/settings/host-owned-settings'
import type { AutomaticAccountSwitchCut } from '../../../providers/accounts/automatic-account-switch'
import type { AccountRecoveryRead } from '../../../providers/accounts/next-account-resolution'
import type {
  AutomaticAccountSwitchResult,
  HostAutomaticAccountSwitchRequest
} from '../../../providers/accounts/automatic-antigravity-account-switch'

export type UsageLimitAccountSwitching = {
  readAccountRecovery?: (input: AccountRecoveryRead) => Promise<ChatAccountRecovery | undefined>
  automaticSwitchAfter?: (provider: AutomaticAccountSwitchProvider) => number
  switchAccountAfterLimit?: (
    input: HostAutomaticAccountSwitchRequest
  ) => Promise<AutomaticAccountSwitchResult | undefined>
  refreshSwitchUsage?: (
    input: HostAutomaticAccountSwitchRequest,
    track: (
      cut: AutomaticAccountSwitchCut,
      isCurrent: () => boolean,
      read: (signal: AbortSignal) => Promise<void>
    ) => Promise<void>
  ) => Promise<void>
  subscribeSwitchEvidence?: (
    changed: (provider: AutomaticAccountSwitchProvider) => void
  ) => () => void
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
