import { useState } from 'react'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { hasUsageData } from '#shared/agent-usage/display/usage-provider-windows'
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

function usageRowShape(p: ProviderRateLimits, chip: UsageChipFacts): UsageRowShape {
  return {
    provider: p.provider,
    name: getUsageRowProviderName(p),
    limitCount: usedSections(p).length,
    chip,
    dimmed: !hasUsageData(p) && !p.apiSpend && !p.usageMetadata?.chatBilledMethod
  }
}

function isSameRow(a: UsageRowShape, b: UsageRowShape | undefined): boolean {
  return (
    b !== undefined &&
    a.provider === b.provider &&
    a.name === b.name &&
    a.limitCount === b.limitCount &&
    a.dimmed === b.dimmed &&
    a.chip.urgent === b.chip.urgent &&
    a.chip.percentage.every((shown, level) => shown === b.chip.percentage[level])
  )
}

/** The rows last drawn from a machine's own answer; unchanged while the next one is awaited. */
function useLastShownUsageRows(
  rows: readonly UsageRowShape[],
  loading: boolean
): readonly UsageRowShape[] {
  const [shown, setShown] = useState<readonly UsageRowShape[]>([])
  const isSame =
    rows.length === shown.length && rows.every((row, index) => isSameRow(row, shown[index]))
  if (!loading && !isSame) {
    setShown(rows)
  }
  return shown
}

/** The agents whose number is still awaited: each keeps its place until its machine answers. */
export function useWaitingUsageRows({
  providers,
  chips,
  loading,
  pending
}: {
  providers: readonly ProviderRateLimits[]
  /** One per provider, in the same order. */
  chips: readonly UsageChipFacts[]
  loading: boolean
  pending: readonly ProviderRateLimits['provider'][]
}): { lastShown: readonly UsageRowShape[]; waiting: readonly UsageRowShape[] } {
  const lastShown = useLastShownUsageRows(
    providers.flatMap((p, index) => {
      const chip = chips[index]
      return chip ? [usageRowShape(p, chip)] : []
    }),
    loading
  )
  const waiting = lastShown.filter(
    ({ provider }) =>
      pending.includes(provider) && !providers.some((answered) => answered.provider === provider)
  )
  return { lastShown, waiting }
}
