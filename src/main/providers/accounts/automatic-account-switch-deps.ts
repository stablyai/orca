import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionAccountHome } from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AutomaticAccountSwitchSettings } from '#shared/settings/host-owned-settings'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'
import type { RecoveryTranscriptReader } from './account-recovery-history'
import type { AccountSwitchSettings, ManagedAccountLane } from './automatic-switch-reason'

export type AccountSwitchStatePatch = Pick<
  AutomaticAccountSwitchSettings,
  'accountCooldowns' | 'automaticAccountSwitchHandledCuts' | 'accountFallbackCooldowns'
>

export type AutomaticAccountSwitchDeps = {
  lane: ManagedAccountLane
  settings: () => AccountSwitchSettings
  saveState: (patch: AccountSwitchStatePatch) => void
  rateLimits:
    | (Pick<RateLimitService, 'cachedAccountUsage'> &
        Partial<Pick<RateLimitService, 'readOtherAccounts' | 'onUsageRevision'>>)
    | null
  hasRecoveredAfter?: (key: string, since: number, now: number) => boolean
  markSignedOut?: (accountId: string, signedOutAt: number) => Promise<void> | void
  launchEnv: () => NodeJS.ProcessEnv
  /** Whether a Claude launch on this home bills an API key or gateway, its login shell included. */
  usesNonSubscriptionAuth?: (home: string) => Promise<boolean>
  launchHome: (record: AgentSessionRecord) => Promise<AgentSessionAccountHome | null>
  hostLaunchHome?: () => Promise<AgentSessionAccountHome | null>
  transcript: RecoveryTranscriptReader
  canPrepare: () => boolean
  select: (
    id: string,
    beforeCommit: (stillIdle: () => boolean) => void
  ) => Promise<{ activeAccountId: string | null } | undefined> | undefined
  now: () => number
}
