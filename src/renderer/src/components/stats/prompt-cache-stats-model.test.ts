import { describe, expect, it } from 'vitest'
import {
  promptCacheOverviewTotal,
  promptCacheProviderViews,
  promptCacheUnmeasuredRuns
} from './prompt-cache-stats-model'
import type { PromptCacheBreakdown } from '../../../../shared/agent-usage/prompt-cache/prompt-cache-breakdown'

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
