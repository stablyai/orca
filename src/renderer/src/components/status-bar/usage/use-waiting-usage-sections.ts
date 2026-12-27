import { useState } from 'react'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { getProviderDisplayName } from '#shared/agent-usage/display/usage-provider-windows'
import { hasUsageDetailsChart } from './usage-details-readings-fallback'
import type { UsageDetailsAccountRow, UsageDetailsAgentSection } from './usage-details-model'

type ProviderId = ProviderRateLimits['provider']

/** What a section looked like, never whose accounts or numbers it had, so it can wait under another machine's name. */
type SectionShape = Pick<UsageDetailsAgentSection, 'provider' | 'name'> & {
  /** One per account row: whether it had a second line. */
  rows: readonly boolean[]
  hasChart: boolean
}

const waitingAccount = (hasSecondLine: boolean, index: number): UsageDetailsAccountRow => ({
  id: `waiting-${index}`,
  label: '',
  sub: hasSecondLine ? '' : null,
  active: false,
  status: 'loading',
  updatedAt: 0,
  stale: false,
  windows: []
})

function waitingSection(shape: SectionShape): UsageDetailsAgentSection {
  return {
    provider: shape.provider,
    name: shape.name,
    waiting: shape.hasChart ? 'chart' : 'line',
    balanceLabel: null,
    accounts: shape.rows.map(waitingAccount),
    pools: [],
    anyLoading: true,
    tightestRemaining: 1000,
    oldestUpdatedAt: null
  }
}

/** The answered sections, with the ones still awaited holding their places until their machine answers. */
export function useWaitingUsageSections(
  answered: readonly UsageDetailsAgentSection[],
  pending: readonly ProviderId[],
  /** Pending agents this machine is likely to have, listed even if never drawn. */
  expected: readonly ProviderId[]
): readonly UsageDetailsAgentSection[] {
  const [drawn, setDrawn] = useState<readonly SectionShape[]>([])
  const live = new Map(answered.map((section) => [section.provider, section]))
  const sections: UsageDetailsAgentSection[] = []
  for (const shape of drawn) {
    const section = live.get(shape.provider)
    if (section) {
      sections.push(section)
      live.delete(shape.provider)
    } else if (pending.includes(shape.provider)) {
      sections.push(waitingSection(shape))
    }
  }
  sections.push(...live.values())
  for (const provider of expected) {
    if (!sections.some((section) => section.provider === provider)) {
      const name = getProviderDisplayName(provider)
      sections.push(waitingSection({ provider, name, rows: [true], hasChart: true }))
    }
  }
  const next = sections.map((section) => ({
    provider: section.provider,
    name: section.name,
    rows: section.accounts.map(
      ({ sub, lastPeriod, windows }) =>
        sub !== null || lastPeriod !== undefined || windows.some((window) => window.updatedAt)
    ),
    hasChart: hasUsageDetailsChart(section)
  }))
  if (JSON.stringify(next) !== JSON.stringify(drawn)) {
    setDrawn(next)
  }
  return sections
}
