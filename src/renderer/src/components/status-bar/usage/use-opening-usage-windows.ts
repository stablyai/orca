import { useState } from 'react'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { pickTightestWindowPool } from './UsageDetailsControls'
import type { UsageDetailsAgentSection } from './usage-details-model'

type WindowByProvider = Partial<Record<ProviderRateLimits['provider'], string>>

/** The limit each agent opens on: chosen once per machine from its live numbers, so later ones never move it. */
export function useOpeningUsageWindows(
  sections: readonly UsageDetailsAgentSection[],
  machineKey: string,
  historyPending: boolean
): WindowByProvider {
  const [chosen, setChosen] = useState<{ machineKey: string; windows: WindowByProvider }>({
    machineKey,
    windows: {}
  })
  const windows = chosen.machineKey === machineKey ? chosen.windows : {}
  const added: WindowByProvider = {}
  for (const section of sections) {
    if (section.waiting || windows[section.provider] !== undefined) {
      continue
    }
    const key =
      section.liveWindowKey ??
      // Without live numbers the stored ones decide, once they are all here.
      (historyPending || section.anyLoading ? null : pickTightestWindowPool(section.pools)?.key)
    if (key) {
      added[section.provider] = key
    }
  }
  if (Object.keys(added).length === 0) {
    return windows
  }
  const next = { ...windows, ...added }
  setChosen({ machineKey, windows: next })
  return next
}
