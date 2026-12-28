import {
  normalizeUsagePercentageDisplayByProvider,
  resolveUsagePercentageDisplay,
  type UsagePercentageDisplayByProvider,
  DEFAULT_USAGE_PERCENTAGE_DISPLAY,
  normalizeUsagePercentageDisplay,
  type UsagePercentageDisplay
} from '../../../../src/shared/agent-usage/display/usage-percentage-display'
import { createStoredPreference } from '../../storage/create-stored-preference'

// Per device, like desktop's setting: one phone can show remaining while the desktop shows used.
export const USAGE_PERCENTAGE_DISPLAY_KEY = 'orca:usagePercentageDisplay'

/** Whether this phone's usage bars show the percentage used (default) or remaining. */
export const { useValue: useDefaultUsageDisplay, setValue: setUsagePercentageDisplay } =
  createStoredPreference<UsagePercentageDisplay>({
    key: USAGE_PERCENTAGE_DISPLAY_KEY,
    initial: DEFAULT_USAGE_PERCENTAGE_DISPLAY,
    decode: normalizeUsagePercentageDisplay,
    encode: String,
    saveFailedMessage: 'Usage percentage display could not be saved'
  })

export const { useValue: useUsageOverrides, setValue: setUsageOverrides } =
  createStoredPreference<UsagePercentageDisplayByProvider>({
    key: 'orca:usagePercentageDisplayByProvider',
    initial: {},
    decode(raw) {
      try {
        return normalizeUsagePercentageDisplayByProvider(JSON.parse(raw ?? '{}'))
      } catch {
        return {}
      }
    },
    encode: JSON.stringify,
    saveFailedMessage: 'Usage overrides could not be saved'
  })

export function useUsagePercentageDisplay(provider?: string): UsagePercentageDisplay {
  return resolveUsagePercentageDisplay(useDefaultUsageDisplay(), useUsageOverrides(), provider)
}
