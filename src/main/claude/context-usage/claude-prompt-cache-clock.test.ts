import { describe, expect, it } from 'vitest'
import { ClaudePromptCacheClock } from './claude-prompt-cache-clock'
import { idleCompactionDue } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-idle-compaction'

type Request = { at: number; read: number; written: number; ttl?: '1h' | '5m'; parent?: string }

// The shape Claude Code 2.1.336 streams for a main-thread request (Agent SDK, partial messages on).
function observe(clock: ClaudePromptCacheClock, { at, read, written, ttl, parent }: Request) {
  const usage = {
    input_tokens: 2,
    cache_read_input_tokens: read,
    cache_creation_input_tokens: written,
    cache_creation: {
      ephemeral_1h_input_tokens: ttl === '1h' ? written : 0,
      ephemeral_5m_input_tokens: ttl === '5m' ? written : 0
    }
  }
  const event = { type: 'message_start', message: { usage } }
  clock.observe({
    message: { type: 'stream_event', parent_tool_use_id: parent ?? null, event },
    observedAt: at
  })
  return idleCompactionDue(clock.current)
}

describe('idle compaction timing from the prompt cache Claude reports', () => {
  it('compacts a large one-hour cache at 90% of its life, counted from the last request', () => {
    const clock = new ClaudePromptCacheClock()
    observe(clock, { at: 1_000, read: 150_000, written: 60_000, ttl: '1h' })
    // A pure cache read renews the lifetime it read; a subagent's requests keep their own cache.
    observe(clock, { at: 5_000, read: 210_000, written: 0 })
    const due = observe(clock, { at: 9_000, read: 0, written: 9_000, ttl: '5m', parent: 'toolu_1' })
    expect(due).toEqual({ dueAt: 5_000 + 3_240_000, expiresAt: 5_000 + 3_600_000 })
  })

  it('forgets the cache once a request neither read nor wrote it', () => {
    const clock = new ClaudePromptCacheClock()
    observe(clock, { at: 0, read: 150_000, written: 60_000, ttl: '1h' })
    expect(observe(clock, { at: 4_000_000, read: 0, written: 0 })).toBeNull()
  })

  it('forgets the measured context once a compaction or /clear replaces the history', () => {
    for (const reset of [
      {
        type: 'system',
        subtype: 'compact_boundary',
        compact_metadata: { trigger: 'manual', pre_tokens: 352_000, post_tokens: 23_500 }
      },
      { type: 'conversation_reset', trigger: 'clear' }
    ]) {
      const clock = new ClaudePromptCacheClock()
      observe(clock, { at: 0, read: 340_000, written: 12_000, ttl: '1h' })
      expect(idleCompactionDue(clock.current)).not.toBeNull()
      clock.observe({ message: reset, observedAt: 9_000 })
      expect(clock.current).toBeNull()
    }
  })

  it('leaves five-minute caches and contexts under 200k tokens alone', () => {
    const fresh = (request: Request) => observe(new ClaudePromptCacheClock(), request)
    expect(fresh({ at: 0, read: 250_000, written: 1_000, ttl: '5m' })).toBeNull()
    expect(fresh({ at: 0, read: 150_000, written: 1_000, ttl: '1h' })).toBeNull()
  })
})
