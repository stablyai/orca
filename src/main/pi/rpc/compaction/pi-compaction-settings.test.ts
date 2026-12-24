import { describe, expect, it } from 'vitest'
import {
  PI_DEFAULT_RESERVE_TOKENS,
  piBackgroundCompactionTriggerTokens,
  resolveAppendedCompactionLeafId,
  resolvePiCompactionPoint
} from './pi-compaction-settings'

describe('pi-compaction-settings', () => {
  it('merges global and project compaction settings with modelOverrides precedence', () => {
    const key = 'anthropic/claude-opus-4-6'
    const g = {
      compaction: { reserveTokens: 16_384, modelOverrides: { [key]: { reserveTokens: 400_000 } } }
    }
    expect(resolvePiCompactionPoint({ contextWindow: 200_000 })).toBe(
      200_000 - PI_DEFAULT_RESERVE_TOKENS
    )
    expect(
      resolvePiCompactionPoint({
        contextWindow: 200_000,
        globalSettings: { compaction: { enabled: false } }
      })
    ).toBeNull()
    expect(
      resolvePiCompactionPoint({
        contextWindow: 200_000,
        globalSettings: { compaction: { enabled: false } },
        projectSettings: { compaction: { enabled: true, reserveTokens: 20_000 } }
      })
    ).toBe(180_000)
    expect(
      resolvePiCompactionPoint({
        contextWindow: 1_000_000,
        modelKey: key,
        globalSettings: g,
        projectSettings: { compaction: { reserveTokens: 32_000 } }
      })
    ).toBe(600_000)
    expect(
      resolvePiCompactionPoint({
        contextWindow: 1_000_000,
        modelKey: key,
        globalSettings: g,
        projectSettings: { compaction: { modelOverrides: { [key]: { reserveTokens: 250_000 } } } }
      })
    ).toBe(750_000)
    expect(piBackgroundCompactionTriggerTokens(200_000)).toBe(130_000)
  })

  it('recovers the original snapshot leaf ID from only the appended helper tail', () => {
    const tail = [
      JSON.stringify({ type: 'model_change', id: 'm1', parentId: 'e2' }),
      JSON.stringify({ type: 'thinking_level_change', id: 't1', parentId: 'm1' }),
      JSON.stringify({ type: 'compaction', id: 'c1', parentId: 't1' })
    ].join('\n')
    expect(resolveAppendedCompactionLeafId(tail)).toBe('e2')
    expect(resolveAppendedCompactionLeafId('')).toBeNull()
  })
})
