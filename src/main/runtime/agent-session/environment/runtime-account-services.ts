import type { PluginUsageReading } from '../../../../shared/plugins/contributions/plugin-usage-provider-contribution'
import type { PluginUsageProviderState } from '../../../plugins/usage/plugin-usage-provider-state'
import type { ClaudeAccountService } from '../../../claude-accounts/service'
import type { CodexAccountService } from '../../../codex-accounts/service'
import type { RateLimitService } from '../../../rate-limits/service/rate-limit-service'
import type {
  ClaudeRateLimitAccountsState,
  CodexRateLimitAccountsState,
  ManagedDataAccountsState
} from '../../../../shared/agent-accounts/managed-account-types'
import type { RateLimitState } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'

export type RuntimeAccountServices = {
  claudeAccounts: ClaudeAccountService
  codexAccounts: CodexAccountService
  rateLimits: RateLimitService
  pluginUsageProviders?: Pick<PluginUsageProviderState, 'snapshot' | 'onChanged'>
}

export type AccountsSnapshot = {
  opencode?: ManagedDataAccountsState
  devin?: ManagedDataAccountsState
  claude: ClaudeRateLimitAccountsState
  codex: CodexRateLimitAccountsState
  rateLimits: RateLimitState
  pluginUsageProviders?: PluginUsageReading[]
}
