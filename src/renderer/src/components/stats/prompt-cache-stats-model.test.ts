import { describe, expect, it } from 'vitest'
import {
  promptCacheOverviewTotal,
  promptCacheProviderViews,
  promptCacheReadIntent,
  promptCacheUnmeasuredRuns
} from './prompt-cache-stats-model'
import { formatSharePercent } from './usage-formatters'
import type { PromptCacheBreakdown } from '#shared/agent-usage/prompt-cache/prompt-cache-breakdown'

const bucket = (runs: number) => ({
  runs,
  promptTokens: runs * 50_000,
  cacheReadTokens: 0,
  cacheWriteTokens: 0
})
const summary = (first: number, unknownRuns: number) => ({
  first: bucket(first),
  resumed: bucket(0),
  short: bucket(0),
  unknownRuns
})

describe('prompt cache provider rows', () => {
  const rows: PromptCacheBreakdown['rows'] = [
    { agent: 'claude', source: 'workers', summary: summary(2, 0) },
    { agent: 'cline', source: 'workers', summary: summary(0, 4) },
    { agent: 'cursor', source: 'bots', summary: summary(1, 1) }
  ]

  it('lists only measurable providers, including ones without runs', () => {
    expect(promptCacheProviderViews(rows).map((view) => view.agent)).toEqual([
      'claude',
      'codex',
      'grok',
      'antigravity'
    ])
  })

  it('counts runs from other agents', () => {
    expect(promptCacheUnmeasuredRuns(rows)).toBe(6)
  })

  it('counts other agents as unknown in the overview total without changing measured runs', () => {
    const total = promptCacheOverviewTotal(rows)
    expect(total.unknownRuns).toBe(6)
    expect(total.first.runs).toBe(2)
  })
})

it('writes a share the way its locale does, and never rounds a partial hit to 0% or 100%', () => {
  expect(formatSharePercent(0.9998, 'de-DE')).toBe('99,98\u00a0%')
  expect(formatSharePercent(0.99999, 'en-US')).toBe('99.99%')
  expect(formatSharePercent(0.00001, 'en-US')).toBe('0.01%')
  expect(formatSharePercent(0.5, 'en-US')).toBe('50%')
})

it('lets only the first read a person asked for wake an idle host', () => {
  expect(promptCacheReadIntent(true, 0)).toEqual({ wake: true })
  expect(promptCacheReadIntent(true, 1)).toEqual({ background: true })
  expect(promptCacheReadIntent(false, 0)).toEqual({ background: true })
})
