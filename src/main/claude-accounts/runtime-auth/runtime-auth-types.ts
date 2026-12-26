import type { ClaudeEnvPatch } from './environment'
import type { UsageReadingAccount } from '../../../shared/agent-usage/rate-limits/rate-limit-types'

export type ClaudeRuntimeAuthPreparation = {
  configDir: string
  runtime?: 'host' | 'wsl'
  wslDistro?: string | null
  wslLinuxConfigDir?: string | null
  envPatch: ClaudeEnvPatch
  /** Set only by a `--account` launch on a host account that is not the selected one. */
  pinnedAccountId?: string
  provenance: string
  /** The account slot whose login this reads (null id: System default, including covered accounts). */
  readingAccount?: UsageReadingAccount
  /** Report unavailable usage without throwing out the entire polling cycle. */
  usageError?: string
}

export type ClaudeLaunchAuthOptions = {
  /** A managed host account the launch must run on, whether or not it is the selected one. */
  accountId?: string
  /** WSL only: a push refreshes the distro's login without a launch's address check. */
  purpose?: 'launch' | 'push'
}
