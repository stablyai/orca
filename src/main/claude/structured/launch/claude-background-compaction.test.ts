import { describe, expect, it } from 'vitest'
import { readClaudePrecomputeOptOut } from './claude-background-compaction'

describe('readClaudePrecomputeOptOut', () => {
  it('ignores flagSettings, detects explicit false from non-flag sources, and returns undefined on unreadable settings', () => {
    expect(readClaudePrecomputeOptOut(null)).toBeUndefined()
    expect(readClaudePrecomputeOptOut({})).toBeUndefined()
    expect(
      readClaudePrecomputeOptOut({
        sources: [
          { source: 'userSettings', settings: {} },
          { source: 'flagSettings', settings: { precomputeCompactionEnabled: false } }
        ]
      })
    ).toBe(false)

    expect(
      readClaudePrecomputeOptOut({
        sources: [
          { source: 'userSettings', settings: { precomputeCompactionEnabled: false } },
          { source: 'flagSettings', settings: { precomputeCompactionEnabled: true } }
        ]
      })
    ).toBe(true)

    expect(
      readClaudePrecomputeOptOut({
        sources: [{ source: 'projectSettings', settings: { precomputeCompactionEnabled: false } }]
      })
    ).toBe(true)
  })
})
