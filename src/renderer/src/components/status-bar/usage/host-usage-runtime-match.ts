import type {
  RateLimitRuntimeTarget,
  UsageReadingAccount
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { claudeAccountDistroKey } from '../../../../../shared/claude-account-identity'
import { getCodexStatusWslKey } from '../accounts/status-bar-runtime-targets'

type AccountProvider = 'claude' | 'codex'

export function matchesRuntime(
  provider: AccountProvider,
  target: RateLimitRuntimeTarget,
  reading: UsageReadingAccount
): boolean {
  if (reading.runtime !== target.runtime) {
    return false
  }
  if (target.runtime === 'host') {
    return true
  }
  if (!reading.wslDistro) {
    return false
  }
  if (!target.wslDistro) {
    return true
  }
  return provider === 'claude'
    ? claudeAccountDistroKey(reading.wslDistro) === claudeAccountDistroKey(target.wslDistro)
    : getCodexStatusWslKey(reading.wslDistro).toLowerCase() ===
        getCodexStatusWslKey(target.wslDistro).toLowerCase()
}
