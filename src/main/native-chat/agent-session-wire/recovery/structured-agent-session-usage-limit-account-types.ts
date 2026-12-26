import type { allowanceFor } from './structured-agent-session-usage-limit-codex-refill'
import type { codexRefillSource } from '../../../runtime/agent-session/installation/codex-refill-source'
import type { AgentSessionUsageLimitContinue } from '../../../../shared/agent-session/lifecycle/stopping/agent-session-usage-limit-continue-wire'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type {
  AutomaticSwitchAdapter,
  AutomaticSwitchProvider
} from '../../../providers/accounts/automatic-switch-adapter'

export type UsageLimitAccountSwitching = {
  manualSwitchAt?: (provider: string) => number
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
  unmanagedCodex?: boolean
  codexRefill?: ReturnType<typeof codexRefillSource>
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
  allowance?: ReturnType<typeof allowanceFor>
  early?: 'named' | 'unnamed'
  /** The saved account the chat moved to, out of quota until `resetsAt`; '' when it has no name. */
  limitedAccount?: string
  limitedAccountMethod?: UsageLimitAccountLabel['method']
}
