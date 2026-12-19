import { describe, expect, it } from 'vitest'
import {
  compactBlockedReason,
  compactTargetError,
  contextThresholds,
  readSessionContext
} from './session-context'

const jsonl = (...entries: unknown[]) => entries.map((entry) => JSON.stringify(entry)).join('\n')
const claude = (input: number, extra = {}) => ({
  type: 'assistant',
  message: {
    usage: {
      input_tokens: input,
      cache_creation_input_tokens: 1000,
      cache_read_input_tokens: 200_000,
      output_tokens: 999
    }
  },
  ...extra
})

describe('session context', () => {
  it('counts the newest main-thread Claude prompt and forgets it after a compaction', () => {
    const before = jsonl(claude(10), claude(99_000), claude(5, { isSidechain: true }))
    expect(readSessionContext('claude', `${before}\n{"trunca`)).toEqual({
      state: 'known',
      tokens: 300_000,
      windowTokens: null,
      level: 'alert'
    })
    const after = `${before}\n${jsonl({ type: 'system', subtype: 'compact_boundary' })}`
    expect(readSessionContext('claude', after)).toEqual({ state: 'unknown', reason: 'compacted' })
  })

  it('reads the Codex prompt size and the window Codex states', () => {
    const line = jsonl({
      type: 'event_msg',
      payload: {
        type: 'token_count',
        info: {
          last_token_usage: { input_tokens: 250_000, cached_input_tokens: 200_000 },
          model_context_window: 400_000
        }
      }
    })
    expect(readSessionContext('codex', line)).toEqual({
      state: 'known',
      tokens: 250_000,
      windowTokens: 400_000,
      level: 'alert'
    })
  })

  it('reads threshold settings and never warns later than the handoff', () => {
    expect(contextThresholds('', undefined)).toEqual({ warn: 120_000, handoff: 150_000 })
    expect(contextThresholds('90k', '200,000')).toEqual({ warn: 90_000, handoff: 200_000 })
    expect(contextThresholds('soon', '100000')).toEqual({ warn: 100_000, handoff: 100_000 })
  })

  it('compacts only the conversation the row was showing', () => {
    const agent = {
      paneId: 'w1:p1',
      seatId: 'w1',
      name: 'worker',
      kind: 'claude',
      cwd: null,
      status: 'idle' as const,
      alive: true,
      session: { kind: 'id' as const, value: 'new' }
    }
    const target = { paneId: 'w1:p1', name: 'worker', session: 'new' }
    expect(compactTargetError([agent], target)).toBeNull()
    expect(compactTargetError([agent], { ...target, session: 'old' })).not.toBeNull()
    expect(compactTargetError([agent], { ...target, name: 'other' })).not.toBeNull()
    expect(compactTargetError([], target)).not.toBeNull()
  })

  it('refuses to type into a session that could be answering a prompt', () => {
    const agent = {
      paneId: 'w1:p1',
      seatId: 'w1',
      name: 'worker',
      kind: 'claude',
      cwd: null,
      alive: true
    }
    expect(compactBlockedReason({ ...agent, status: 'idle' })).toBeNull()
    for (const status of ['blocked', 'working', 'unknown'] as const) {
      expect(compactBlockedReason({ ...agent, status })).not.toBeNull()
    }
    expect(compactBlockedReason({ ...agent, kind: null, status: 'idle' })).not.toBeNull()
  })
})
