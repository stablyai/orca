import { defineFixture } from '../../component-fixtures/component-fixture'
import { createEmptyRateLimitState } from '../../../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import type {
  ProviderRateLimits,
  RateLimitWindow
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { ComposerUsageMeter } from './ComposerUsageMeter'
import { UsageRingStrip } from './UsageRingStrip'

const NOW = Date.now()
const HOUR = 60 * 60_000
const DAY = 24 * HOUR

function win(usedPercent: number, windowMinutes: number, resetsInMs: number): RateLimitWindow {
  return { usedPercent, windowMinutes, resetsAt: NOW + resetsInMs, resetDescription: null }
}

function provider(
  id: ProviderRateLimits['provider'],
  windows: Partial<ProviderRateLimits>
): ProviderRateLimits {
  return {
    provider: id,
    session: null,
    weekly: null,
    updatedAt: NOW - 30_000,
    error: null,
    status: 'ok',
    ...windows
  }
}

// Under pace, a little over, and well over pace, so each band shows.
const store = {
  rateLimits: createEmptyRateLimitState({
    claude: provider('claude', {
      session: win(42, 300, 3 * HOUR),
      weekly: win(61, 10_080, 2 * DAY)
    }),
    codex: provider('codex', {
      session: win(57, 300, 2.5 * HOUR),
      weekly: win(20, 10_080, 5 * DAY)
    }),
    grok: provider('grok', { session: win(88, 300, 2 * HOUR), weekly: win(35, 10_080, 6 * DAY) })
  }),
  detectedAgentIds: null
}

export const railRings = defineFixture({
  width: 40,
  store,
  render: () => (
    <div className="flex h-72 flex-col items-center bg-sidebar">
      <UsageRingStrip orientation="vertical" className="mt-auto mb-3.5" />
    </div>
  )
})

export const sidebarRow = defineFixture({
  width: 280,
  store,
  render: () => (
    <div className="bg-worktree-sidebar py-2">
      <UsageRingStrip orientation="horizontal" />
    </div>
  )
})

export const composerMeter = defineFixture({
  width: 360,
  store,
  render: () => (
    <div className="flex justify-end bg-background p-3">
      <ComposerUsageMeter agent="claude" />
    </div>
  )
})
