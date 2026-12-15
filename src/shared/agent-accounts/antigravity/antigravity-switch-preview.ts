import type { ProviderRateLimits } from '../../agent-usage/rate-limits/rate-limit-types'
import { previewAccountSwitch } from '../account-switch-preview'
import { ACCOUNT_USAGE_STALE_THRESHOLD_MS } from '../account-switch-usage'
import type { AntigravityAccountState } from './antigravity-account-types'
import {
  agyGroupQuotaKnown,
  agyReadingVetoesGroup,
  isAgyAccountCoolingDown,
  type AgyQuotaGroup
} from './antigravity-switch-quota'

export function previewAntigravityAccountSwitch({
  state,
  readings,
  cooldowns,
  isPaused,
  group,
  now
}: {
  state: AntigravityAccountState
  readings: ReadonlyMap<string, ProviderRateLimits>
  cooldowns: Readonly<Record<string, number>> | undefined
  isPaused: (id: string) => boolean
  group: AgyQuotaGroup
  now: number
}) {
  return previewAccountSwitch(state.accounts, state.selectedAccountId, (account) => {
    const reason = Object.hasOwn(state.automaticSwitchSkipped ?? {}, account.id)
      ? state.automaticSwitchSkipped?.[account.id]
      : undefined
    if (reason === 'same-login') {
      return reason
    }
    if (isPaused(account.id)) {
      return 'paused'
    }
    if (reason) {
      return reason
    }
    if (isAgyAccountCoolingDown(cooldowns, account.id, group, now)) {
      return 'cooldown'
    }
    const reading = readings.get(account.id)
    if (agyReadingVetoesGroup(reading, group, now, ACCOUNT_USAGE_STALE_THRESHOLD_MS)) {
      return 'spent'
    }
    return { quotaKnown: agyGroupQuotaKnown(reading, group, now, ACCOUNT_USAGE_STALE_THRESHOLD_MS) }
  })
}
