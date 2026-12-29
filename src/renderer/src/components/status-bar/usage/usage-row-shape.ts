import { useState } from 'react'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { hasUsageData } from '#shared/agent-usage/display/usage-provider-windows'
import type { UsageChipFacts, UsageRowWidths } from '../composition/status-bar-usage-collapse'
import { createPendingProviderSnapshot } from '../composition/status-bar-provider-visibility'
import type { StatusBarUsageView } from './status-bar-usage-view'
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

/** A waiting agent this window has never drawn; most plans have a session and a weekly limit. */
const unreadRowShape = (provider: UsageRowShape['provider']): UsageRowShape => ({
  ...usageRowShape(createPendingProviderSnapshot(provider), {
    provider,
    urgent: false,
    percentage: [false, false, false]
  }),
  limitCount: 2
})

/** A waiting chip never measured gets room for its icon and a short bar. */
export function withUnreadChipWidths(
  widths: UsageRowWidths,
  waiting: readonly UsageRowShape[]
): UsageRowWidths {
  const chips = { ...widths.chips }
  for (const { provider } of waiting) {
    chips[provider] ??= [48, 48, 48]
  }
  return { ...widths, chips }
}

/** The agents whose number is still awaited: each keeps its place until its machine answers. */
export function useWaitingUsageRows(
  answered: readonly ProviderRateLimits[],
  /** One per answered agent, in the same order. */
  chips: readonly UsageChipFacts[],
  view: Pick<
    StatusBarUsageView,
    'expectedUsageProviders' | 'pendingUsageProviders' | 'usageLoading'
  >
): readonly UsageRowShape[] {
  // The rows on screen, so a pick made mid-load keeps them and never revives one that left.
  const [drawn, setDrawn] = useState<readonly UsageRowShape[]>([])
  const next = answered.flatMap((p, index) => {
    const chip = chips[index]
    return chip ? [usageRowShape(p, chip)] : []
  })
  const unread = next.length > 0 ? view.expectedUsageProviders.map(unreadRowShape) : []
  const waiting: UsageRowShape[] = []
  for (const row of view.usageLoading ? [...drawn, ...unread] : []) {
    if (
      view.pendingUsageProviders.some((id) => id === row.provider) &&
      !next.some((shown) => shown.provider === row.provider)
    ) {
      waiting.push(row)
      next.push(row)
    }
  }
  if (next.length !== drawn.length || !next.every((row, index) => isSameRow(row, drawn[index]))) {
    setDrawn(next)
  }
  return waiting
}
