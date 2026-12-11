import { describe, expect, it } from 'vitest'
import { copilotUsageAggregation } from './copilot-usage-aggregation'
import { parseCopilotUsageRow } from './copilot-usage-row-parsing'
import type { CopilotUsageAttributedEvent, CopilotUsageRow } from './types'

function row(overrides: Partial<CopilotUsageRow>): CopilotUsageRow {
  return {
    id: 1,
    session_id: 'session-1',
    event_id: 'evt-1',
    model: 'gpt-5-test',
    copilot_usage_model: null,
    input_tokens: 100,
    output_tokens: 20,
    cache_read_tokens: 10,
    cache_write_tokens: 30,
    reasoning_tokens: 5,
    created_at: '2026-05-01T10:00:00.000Z',
    cwd: '/tmp/orca/repo/wt-1',
    ...overrides
  }
}

describe('parseCopilotUsageRow', () => {
  it('maps cache and reasoning subsets and prefers copilot_usage_model', () => {
    const parsed = parseCopilotUsageRow(row({ copilot_usage_model: 'gpt-5.6-luna' }))
    expect(parsed).toMatchObject({
      sessionId: 'session-1',
      model: 'gpt-5.6-luna',
      inputTokens: 100,
      cachedInputTokens: 40,
      cacheWriteTokens: 30,
      outputTokens: 20,
      reasoningOutputTokens: 5,
      totalTokens: 120,
      eventKey: 'event:session-1:evt-1'
    })
  })

  it('keys null or blank event_id rows by row id so they stay distinct', () => {
    const first = parseCopilotUsageRow(row({ id: 7, event_id: null }))
    const second = parseCopilotUsageRow(row({ id: 8, event_id: null }))
    const blank = parseCopilotUsageRow(row({ id: 9, event_id: '   ' }))
    expect(first?.eventKey).toBe('id:session-1:7')
    expect(second?.eventKey).toBe('id:session-1:8')
    expect(blank?.eventKey).toBe('id:session-1:9')
    expect(new Set([first?.eventKey, second?.eventKey, blank?.eventKey]).size).toBe(3)
  })

  it('tolerates a missing model column', () => {
    expect(parseCopilotUsageRow(row({ model: null }))?.model).toBeNull()
  })

  it('drops rows without timestamps or token totals', () => {
    expect(parseCopilotUsageRow(row({ created_at: null }))).toBeNull()
    expect(parseCopilotUsageRow(row({ input_tokens: 0, output_tokens: 0 }))).toBeNull()
  })

  it('marks gpt-5.4 rows above the Codex long-context gate before aggregation', () => {
    const longRow = parseCopilotUsageRow(
      row({
        model: 'gpt-5.4',
        copilot_usage_model: null,
        input_tokens: 300_000,
        cache_read_tokens: 0,
        cache_write_tokens: 0,
        output_tokens: 10,
        reasoning_tokens: 0
      })
    )
    expect(longRow).toMatchObject({
      longContextInputTokens: 300_000,
      longContextOutputTokens: 10
    })
    const shortRow = parseCopilotUsageRow(
      row({
        model: 'gpt-5.4',
        copilot_usage_model: null,
        input_tokens: 100_000,
        cache_read_tokens: 0,
        cache_write_tokens: 0,
        output_tokens: 10,
        reasoning_tokens: 0
      })
    )
    expect(shortRow).toMatchObject({
      longContextInputTokens: 0,
      longContextOutputTokens: 0
    })
  })
})

describe('copilotUsageAggregation', () => {
  it('rolls daily and session totals for attributed events', () => {
    const events: CopilotUsageAttributedEvent[] = [
      {
        sessionId: 'session-1',
        timestamp: '2026-05-01T10:00:00.000Z',
        eventKey: 'event:session-1:a',
        model: 'gpt-5-test',
        cwd: '/tmp/orca/repo/wt-1',
        inputTokens: 100,
        cachedInputTokens: 40,
        cacheWriteTokens: 30,
        outputTokens: 20,
        reasoningOutputTokens: 5,
        totalTokens: 120,
        longContextInputTokens: 0,
        longContextCachedInputTokens: 0,
        longContextCacheWriteTokens: 0,
        longContextOutputTokens: 0,
        day: '2026-05-01',
        projectKey: 'cwd:/tmp/orca/repo/wt-1',
        projectLabel: 'repo/wt-1',
        repoId: null,
        worktreeId: null
      },
      {
        sessionId: 'session-1',
        timestamp: '2026-05-01T11:00:00.000Z',
        eventKey: 'event:session-1:b',
        model: 'gpt-5-test',
        cwd: '/tmp/orca/repo/wt-1',
        inputTokens: 50,
        cachedInputTokens: 10,
        cacheWriteTokens: 0,
        outputTokens: 10,
        reasoningOutputTokens: 0,
        totalTokens: 60,
        longContextInputTokens: 0,
        longContextCachedInputTokens: 0,
        longContextCacheWriteTokens: 0,
        longContextOutputTokens: 0,
        day: '2026-05-01',
        projectKey: 'cwd:/tmp/orca/repo/wt-1',
        projectLabel: 'repo/wt-1',
        repoId: null,
        worktreeId: null
      }
    ]

    const { sessions, dailyAggregates } = copilotUsageAggregation.aggregate(events)
    expect(sessions).toHaveLength(1)
    expect(sessions[0]?.eventCount).toBe(2)
    expect(sessions[0]?.totalTokens).toBe(180)
    expect(dailyAggregates.reduce((sum, entry) => sum + entry.totalTokens, 0)).toBe(180)
  })
})
