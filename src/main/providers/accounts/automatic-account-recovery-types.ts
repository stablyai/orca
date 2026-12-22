import type { AgentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'
import type { AccountSwitchStatePatch } from './automatic-account-switch'
import type { AccountSwitchSettings } from './automatic-switch-reason'
import type { RecoveryProvider } from './automatic-account-recovery-rules'
import type { RecoveryReadingGuard } from './automatic-account-recovery-readings'

export type RecoveryRateLimits = Pick<RateLimitService, 'cachedAccountUsage'> &
  Partial<
    Pick<
      RateLimitService,
      'onUsageRevision' | 'fetchInactiveClaudeAccountsOnOpen' | 'fetchInactiveCodexAccountsOnOpen'
    >
  >

export type HostSelection = {
  accountMutationIdle: () => boolean
  selectHostAccountIfIdle: (
    id: string | null,
    beforeCommit: (stillIdle: () => boolean, selectedCovered?: boolean) => void,
    options?: { preserveExistingChats?: boolean }
  ) => Promise<{ activeAccountId: string | null } | undefined> | undefined
}

export type AutomaticAccountRecoveryRunOptions = {
  isCancelled?: () => boolean
  forceRefresh?: boolean
  noteRefreshFailure?: () => void
}

export type AutomaticAccountRecoveryDeps = {
  settings: () => AccountSwitchSettings
  saveState: (patch: AccountSwitchStatePatch) => void
  onSettingsChanged?: (
    listener: (updates: Readonly<Record<string, unknown>>) => void
  ) => (() => void) | void
  rateLimits: () => RecoveryRateLimits | null
  rateLimitsSource?: {
    usageRateLimits: () => RecoveryRateLimits | null
    onRateLimits: Set<(service: RateLimitService) => void>
  }
  hostAccountSelection: (provider: RecoveryProvider) => HostSelection | null | undefined
  launchEnv: (provider: RecoveryProvider, settings: AccountSwitchSettings) => NodeJS.ProcessEnv
  hostLaunchHome: (provider: RecoveryProvider) => Promise<AgentSessionAccountHome | null>
  setTimer?: (run: () => void, delayMs: number) => { cancel: () => void }
  now?: () => number
  readingGuard?: RecoveryReadingGuard
}
