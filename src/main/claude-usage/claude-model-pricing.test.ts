import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { estimateCostUsd, normalizeModelForPricing } from './claude-model-pricing'
import { readClaudeUsageScanFile } from './transcript-record-parser'

describe('normalizeModelForPricing zero-minor aliases', () => {
  it.each([
    ['claude-sonnet-4-0', 'claude-sonnet-4'],
    ['claude-opus-4-0', 'claude-opus-4'],
    ['anthropic/claude-sonnet-4.0', 'claude-sonnet-4'],
    ['claude-sonnet-4-0[1m]', 'claude-sonnet-4'],
    ['claude-sonnet-4-20250514', 'claude-sonnet-4'],
    ['claude-opus-5.0', 'claude-opus-5'],
    ['claude-sonnet-4-5', 'claude-sonnet-4-5'],
    ['claude-sonnet-9-0', null],
    ['claude-sonnet-4-9', null]
  ])('maps %s to %s', (model, expected) => {
    expect(normalizeModelForPricing(model)).toBe(expected)
  })
})

let folder: string | undefined
afterEach(async () => {
  if (folder) {
    await rm(folder, { recursive: true, force: true })
  }
})

it('prices a turn in Fast at the Fast rate of its model', async () => {
  const transcripts = (folder = await mkdtemp(join(tmpdir(), 'orca-claude-pricing-')))
  const costOfTurn = async (model: string, speed: string): Promise<number | null> => {
    const transcript = join(transcripts, 'session.jsonl')
    await writeFile(
      transcript,
      JSON.stringify({
        type: 'assistant',
        sessionId: 'session',
        timestamp: '2026-12-01T12:00:00.000Z',
        message: {
          model,
          usage: {
            input_tokens: 100,
            output_tokens: 1_000,
            cache_read_input_tokens: 50_000,
            cache_creation_input_tokens: 5_000,
            cache_creation: { ephemeral_1h_input_tokens: 3_000 },
            speed
          }
        }
      })
    )
    const [turn] = (await readClaudeUsageScanFile(transcript)).turns
    return estimateCostUsd(turn.model, turn)
  }

  expect(await costOfTurn('claude-opus-5-5', 'standard')).toBeCloseTo(
    (100 * 4 + 1_000 * 20 + 50_000 * 0.2 + 2_000 * 5 + 3_000 * 8) / 1_000_000,
    10
  )
  expect(await costOfTurn('claude-opus-5-5', 'fast')).toBeCloseTo(
    (100 * 8 + 1_000 * 40 + 50_000 * 0.4 + 2_000 * 10 + 3_000 * 16) / 1_000_000,
    10
  )
  expect(await costOfTurn('claude-opus-4-7', 'fast')).toBeCloseTo(
    (100 * 30 + 1_000 * 150 + 50_000 * 3 + 2_000 * 37.5 + 3_000 * 60) / 1_000_000,
    10
  )
  // The opaque alias of Opus 4.6.
  expect(await costOfTurn('model_placeholder_m26', 'fast')).toBeCloseTo(
    (100 * 30 + 1_000 * 150 + 50_000 * 3 + 2_000 * 37.5 + 3_000 * 60) / 1_000_000,
    10
  )
})
