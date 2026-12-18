import type {
  ProviderRateLimits,
  RateLimitState
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { getObservedAccountUsage } from '../../../shared/agent-usage/rate-limits/account-usage-observations'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { selectNextHostAccount } from '../../providers/accounts/next-account-resolution'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'
import { STALE_THRESHOLD_MS } from '../../rate-limits/service/service-types'
import type { ClaudeAccountService } from '../service'
import { normalizeClaudeRuntimeSelection } from './runtime-selection'

const COOLDOWN_MS = 60_000
const FAILED_RETRY_MS = 10 * 60_000

function peakUsed(limits: ProviderRateLimits | null | undefined): number {
  return Math.max(limits?.session?.usedPercent ?? 0, limits?.weekly?.usedPercent ?? 0)
}

/** Moves off the host's active Claude account at the user's threshold, before a limit stops a turn.
 *  Which account comes next follows the same rules as the switch after a limit. */
export function createClaudeThresholdSwitch(deps: {
  getSettings: () => GlobalSettings
  rateLimits: Pick<RateLimitService, 'cachedAccountUsage'>
  claudeAccounts: Pick<ClaudeAccountService, 'selectHostAccountIfIdle'>
  pickNext?: typeof selectNextHostAccount
  now?: () => number
}): (state: RateLimitState) => void {
  const pickNext = deps.pickNext ?? selectNextHostAccount
  const now = deps.now ?? Date.now
  const failedAt = new Map<string, number>()
  let lastAttemptAt = -Infinity
  let busy = false

  const switchFrom = async (activeId: string, threshold: number): Promise<void> => {
    const settings = deps.getSettings()
    const observations = deps.rateLimits.cachedAccountUsage('claude', true)
    const hasRoom = (id: string): boolean => {
      const reading = getObservedAccountUsage(observations, {
        accountId: id,
        runtime: 'host',
        wslDistro: null
      })
      return !reading || now() - reading.updatedAt > STALE_THRESHOLD_MS
        ? true
        : peakUsed(reading) < threshold
    }
    const next = await pickNext({
      provider: 'claude',
      settings: {
        ...settings,
        claudeManagedAccounts: settings.claudeManagedAccounts.filter(
          ({ id }) =>
            id === activeId ||
            (hasRoom(id) && now() - (failedAt.get(id) ?? -Infinity) >= FAILED_RETRY_MS)
        )
      },
      observations,
      cooldowns: settings.accountCooldowns?.claude,
      launchEnv: process.env,
      activeAccount: { id: activeId, home: '' },
      affectedChats: [],
      now: now()
    })
    if (!next) {
      return
    }
    try {
      await deps.claudeAccounts.selectHostAccountIfIdle(next.id, (stillIdle) => {
        if (!stillIdle()) {
          throw new Error('Claude accounts are busy')
        }
      })
    } catch (error) {
      // Skip it for a while so a broken account cannot trap the rotation.
      failedAt.set(next.id, now())
      throw error
    }
  }

  return (state) => {
    const settings = deps.getSettings()
    const threshold = settings.claudeAccountSwitchThreshold
    const activeId = normalizeClaudeRuntimeSelection(settings).host
    if (
      settings.automaticAccountSwitching !== true ||
      !threshold ||
      !activeId ||
      busy ||
      now() - lastAttemptAt < COOLDOWN_MS
    ) {
      return
    }
    // The meter can be reading a WSL account or the one we just left; act only on the host account's own reading.
    const reading = state.claude?.usageMetadata?.readingAccount
    if (
      state.claudeTarget.runtime !== 'host' ||
      reading?.runtime !== 'host' ||
      reading.accountId !== activeId ||
      peakUsed(state.claude) < threshold
    ) {
      return
    }
    busy = true
    lastAttemptAt = now()
    switchFrom(activeId, threshold)
      .catch((error: unknown) => console.warn('[claude-accounts] Threshold switch failed:', error))
      .finally(() => {
        busy = false
      })
  }
}
