import { useState } from 'react'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { hasUsageData } from '../../../../../shared/agent-usage/display/usage-provider-windows'
import type { UsageChipFacts } from '../composition/status-bar-usage-collapse'
import { getUsageRowProviderName } from './usage-chip-title'
import { usedSections } from './usage-headline-sections'

/** What a usage row looked like, never what it read, so it can wait under another machine's name. */
export type UsageRowShape = {
  provider: ProviderRateLimits['provider']
  name: string
  limitCount: number
  chip: UsageChipFacts
  /** The chip drew its icon dimmed, as it does without a reading. */
  dimmed: boolean
}

export function usageRowShape(p: ProviderRateLimits, chip: UsageChipFacts): UsageRowShape {
  return {
    provider: p.provider,
    name: getUsageRowProviderName(p),
    limitCount: usedSections(p).length,
    chip,
    dimmed: !hasUsageData(p) && !p.apiSpend && !p.usageMetadata?.chatBilledMethod
  }
}

/** The rows last drawn from a machine's own answer; unchanged while the next one is awaited. */
export function useLastShownUsageRows(
  rows: readonly UsageRowShape[],
  loading: boolean
): readonly UsageRowShape[] {
  const [shown, setShown] = useState<readonly UsageRowShape[]>([])
  if (!loading && rows !== shown && JSON.stringify(rows) !== JSON.stringify(shown)) {
    setShown(rows)
  }
  return shown
}
