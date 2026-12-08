import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '../../../store/index'
import { formatWindowSegmentLabel, pickTightestWindowPool } from './UsageDetailsControls'
import type { UsageDetailsWindowPool } from './usage-details-model'

afterEach(() => {
  vi.unstubAllGlobals()
})

function makePool(key: string, label: string, remaining: number | null): UsageDetailsWindowPool {
  return {
    key,
    readingWindowKey: key,
    label,
    windowMinutes: 10_080,
    totalAccounts: 2,
    estimate: { kind: 'lasts' },
    pool:
      remaining === null
        ? null
        : {
            count: 2,
            pooledUsedPercent: 100 - remaining,
            pooledRemainingPercent: remaining,
            displayedPercent: remaining,
            meanElapsedShare: 0.5,
            soonestResetAt: null,
            meanResetRemainingMs: null,
            oldestUpdatedAt: 1_775_000_000_000,
            segments: []
          }
  }
}

describe('per-agent usage details view memory and tightest window selection', () => {
  it('persists independent per-agent views without overwriting sibling agents', () => {
    const uiSet = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('window', { api: { ui: { set: uiSet } } })
    useAppStore.setState({ usageDetailsViewByAgent: {} })

    useAppStore.getState().setUsageDetailsViewForAgent('codex', 'trend')
    useAppStore.getState().setUsageDetailsViewForAgent('claude', 'pace')

    expect(useAppStore.getState().usageDetailsViewByAgent).toEqual({
      codex: 'trend',
      claude: 'pace'
    })
    expect(uiSet).toHaveBeenNthCalledWith(1, { usageDetailsViewByAgent: { codex: 'trend' } })
    expect(uiSet).toHaveBeenNthCalledWith(2, { usageDetailsViewByAgent: { claude: 'pace' } })
  })

  it('picks the tightest measured window by default and formats short segment labels', () => {
    const pools = [
      makePool('w1', 'Gemini · Weekly', 62),
      makePool('w2', 'Gemini · 5h', 23),
      makePool('w3', 'Claude/GPT · Weekly', 0),
      makePool('w4', 'Claude/GPT · 5h', 0)
    ]
    expect(pickTightestWindowPool(pools)?.key).toBe('w3')
    expect(
      pickTightestWindowPool([makePool('u1', 'Weekly', null), makePool('u2', 'Fable', 40)])?.key
    ).toBe('u2')

    expect(formatWindowSegmentLabel('Weekly')).toBe('Weekly')
    expect(formatWindowSegmentLabel('Fable')).toBe('Fable')
    expect(formatWindowSegmentLabel('5-hour')).toBe('5h')
    expect(formatWindowSegmentLabel('Gemini · Weekly')).toBe('Gemini weekly')
    expect(formatWindowSegmentLabel('Gemini · 5h')).toBe('Gemini 5h')
    expect(formatWindowSegmentLabel('Gemini models · Weekly')).toBe('Gemini weekly')
    expect(formatWindowSegmentLabel('Claude/GPT · Weekly')).toBe('Claude/GPT weekly')
    expect(formatWindowSegmentLabel('Claude/GPT · 5h')).toBe('Claude/GPT 5h')
  })
})
