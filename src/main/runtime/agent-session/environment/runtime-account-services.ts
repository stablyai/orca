import type { ClaudeAccountService } from '../../../claude-accounts/service'
import type { CodexAccountService } from '../../../codex-accounts/service'
import type { RateLimitService } from '../../../rate-limits/service/rate-limit-service'
import type {
  ClaudeRateLimitAccountsState,
  CodexRateLimitAccountsState,
  ManagedDataAccountsState
} from '../../../../shared/agent-accounts/managed-account-types'
import type { RateLimitState } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  ACCOUNTS_MANAGED_BY_DESKTOP_ERROR_CODE,
  hostAccountsManagedByDesktopMessage,
  type HostAccountLaunchEnv
} from '../../../../shared/agent-launch/startup/host-account-launch-env'

export function requireRuntimeAccountServices(
  services: RuntimeAccountServices | null,
  desktop: HostAccountLaunchEnv | null
): RuntimeAccountServices {
  if (services) {
    return services
  }
  throw desktop
    ? Object.assign(new Error(hostAccountsManagedByDesktopMessage(desktop.wslDistro)), {
        code: ACCOUNTS_MANAGED_BY_DESKTOP_ERROR_CODE
      })
    : new Error('Account services are not configured on this runtime')
}

export type RuntimeAccountServices = {
  claudeAccounts: ClaudeAccountService
  codexAccounts: CodexAccountService
  rateLimits: RateLimitService
}

export type AccountsSnapshot = {
  opencode?: ManagedDataAccountsState
  devin?: ManagedDataAccountsState
  claude: ClaudeRateLimitAccountsState
  codex: CodexRateLimitAccountsState
  rateLimits: RateLimitState
}
