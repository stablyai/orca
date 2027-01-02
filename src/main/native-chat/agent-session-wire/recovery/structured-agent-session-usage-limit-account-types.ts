import type { AgentSessionUsageLimitContinue } from '../../../../shared/agent-session/lifecycle/stopping/agent-session-usage-limit-continue-wire'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AccountQuotaDemand } from '#shared/agent-accounts/next-account-in-order'
import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type {
  AutomaticSwitchAdapter,
  AutomaticSwitchProvider
} from '../../../providers/accounts/automatic-switch-adapter'

export type { UsageLimitProviderFallbackDeps } from './structured-agent-session-usage-limit-fallback-types'

export type UsageLimitAccountSwitching = {
  savedAntigravityUsage?: (id: string) => ProviderRateLimits | undefined | null
  manualSwitchAt?: (provider: string) => number
  /** Whether stopped chats may follow the host onto the saved account it is on now. */
  followsPickedAccount?: (provider: string) => boolean
  automaticSwitchAdapters?: ReadonlyMap<AutomaticSwitchProvider, AutomaticSwitchAdapter>
  /** A turn succeeded on the account `record` launched under (`startedAt` lower-bounds its start); must not throw. */
  noteTurnSucceeded?: (record: AgentSessionRecord, startedAt: number) => void
  /** Subscribes to rate-limit state updates that clear recovered fallback cooldowns. */
  subscribeFallbackCooldownUsageRecovery?: () => () => void
}

export type UsageLimitAccountUsage = {
  key: string
  redeemedAt?: number
  read: () => ProviderRateLimits | null
  refresh: (notWithinMs?: number) => boolean
}

export type UsageLimitAccountScope = {
  scope: string
  earlyReading?: (
    cut: { chain?: number; resetsAt: number },
    now: number
  ) => ProviderRateLimits | undefined | null
  /** A saved Antigravity account's cached usage, at any age. */
  savedReading?: () => ProviderRateLimits | undefined | null
  /** The model the next turn runs, which may have been picked after the stop. */
  nextDemand?: AccountQuotaDemand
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
  spentHost?: boolean
  resetsAt: number
  unknownReset: boolean
  awaitingReading: boolean
  awaitingRoom: boolean
  /** A room reading, rather than a reset time, made this cut eligible. */
  releasedByRoom: boolean
  early?: 'named' | 'unnamed'
  staleRefusalAt?: number
  /** The saved account the chat moved to, out of quota until `resetsAt`; '' when it has no name. */
  limitedAccount?: string
  limitedAccountMethod?: UsageLimitAccountLabel['method']
}
