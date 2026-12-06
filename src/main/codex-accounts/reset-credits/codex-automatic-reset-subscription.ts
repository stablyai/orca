import {
  codexAutomaticResetEnabled,
  codexUsageNeedsReset
} from '../../../shared/agent-accounts/codex/codex-automatic-reset-policy'
import type { Store } from '../../persistence/loading-store/store'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'
import type { CodexAccountService } from '../service'

export function connectCodexAutomaticResets(
  store: Store,
  rateLimits: RateLimitService,
  codexAccounts: CodexAccountService
): void {
  const checkExpiringReset = (): Promise<void> => codexAccounts.checkExpiringResetCredit()
  const checkLowQuota = (): void => {
    void codexAccounts
      .checkExpiringResetCredit(true)
      .catch((error: unknown) =>
        console.warn('[codex-accounts] Could not check the low-quota reset credit:', error)
      )
  }
  let stopQuotaState: (() => void) | undefined
  let stopQuotaUpdates: (() => void) | undefined
  const syncCodexAutoReset = (): void => {
    const accounts = store.getSettings().codexManagedAccounts
    rateLimits.setCodexAutoResetPoller(
      accounts.some(codexAutomaticResetEnabled) ? checkExpiringReset : null
    )
    const watchQuota = accounts.some((account) => account.autoUseResetOnLowQuota === true)
    if (watchQuota && !stopQuotaState) {
      stopQuotaState = rateLimits.onStateChange(({ rateLimits: state }) => {
        if (state.codex && codexUsageNeedsReset(state.codex)) {
          checkLowQuota()
        }
      })
      stopQuotaUpdates = rateLimits.onUsageChange((updates) => {
        if (
          updates.some(
            (update) => update.provider === 'codex' && codexUsageNeedsReset(update.rateLimits)
          )
        ) {
          checkLowQuota()
        }
      })
    } else if (!watchQuota) {
      stopQuotaState?.()
      stopQuotaUpdates?.()
      stopQuotaState = undefined
      stopQuotaUpdates = undefined
    }
  }
  store.onSettingsChanged((updates) => {
    if ('codexManagedAccounts' in updates) {
      syncCodexAutoReset()
    }
  })
  syncCodexAutoReset()
}
