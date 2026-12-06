import { isDeepStrictEqual } from 'node:util'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS } from '../../../shared/settings/host-owned-settings'
import {
  normalizeProviderAccountTiers,
  normalizeReserveAllowed
} from '../../../shared/settings/provider-account-tiers'

export function applyProviderAccountTierSettingsUpdate(
  current: GlobalSettings,
  updates: Partial<GlobalSettings>
): void {
  for (const key of ['providerAccountTiers', 'reserveAllowed'] as const) {
    const patch = updates[key]
    if (!patch || typeof patch !== 'object') {
      delete updates[key]
      continue
    }
    const stored = current[key] ?? {}
    const next = { ...stored }
    const normalized =
      key === 'providerAccountTiers'
        ? normalizeProviderAccountTiers(patch)
        : normalizeReserveAllowed(patch)
    for (const provider of AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS) {
      if (
        !Object.hasOwn(patch, provider) ||
        isDeepStrictEqual(stored[provider], normalized[provider])
      ) {
        continue
      }
      Object.assign(next, { [provider]: normalized[provider] })
      if (next[provider] === undefined) {
        delete next[provider]
      }
    }
    if (isDeepStrictEqual(stored, next)) {
      delete updates[key]
    } else {
      Object.assign(updates, { [key]: next })
    }
  }
}
