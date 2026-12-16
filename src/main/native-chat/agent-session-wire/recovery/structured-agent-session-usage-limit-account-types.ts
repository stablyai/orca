import type { AgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionUsageLimitContinue } from '../../../../shared/agent-session/lifecycle/stopping/agent-session-usage-limit-continue-wire'
import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type {
  AutomaticSwitchAdapter,
  AutomaticSwitchProvider
} from '../../../providers/accounts/automatic-switch-adapter'

export type UsageLimitAccountSwitching = {
  chatPoolIdentity?: (
    record: AgentSessionRecord
  ) => ((home: AgentSessionAccountHome) => string | undefined) | undefined
  automaticSwitchAdapters?: ReadonlyMap<AutomaticSwitchProvider, AutomaticSwitchAdapter>
}

export type UsageLimitAccountUsage = {
  key: string
  read: () => ProviderRateLimits | null
  refresh: (notWithinMs?: number) => boolean
}

export type UsageLimitAccountScope = {
  scope: string
  nonSubscription?: boolean
  account?: UsageLimitAccountUsage
  bootstrap?: (notWithinMs?: number) => boolean
}

export type UsageLimitAccountLabel = {
  label: string
  /** Set when `label` is only the sign-in method's name. */
  method?: AgentSessionUsageLimitContinue['limitedAccountMethod']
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
  limitedAccountMethod?: UsageLimitAccountLabel['method']
}
