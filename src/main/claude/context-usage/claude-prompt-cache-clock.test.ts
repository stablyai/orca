import { describe, expect, it } from 'vitest'
import { ClaudePromptCacheClock } from './claude-prompt-cache-clock'
import { idleCompactionDue } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-idle-compaction'

// The shape Claude Code 2.1.336 streams for a main-thread request (Agent SDK, partial messages on).
function messageStart(
  usage: { read: number; written: number; ttl: '1h' | '5m' | null },
  parentToolUseId: string | null = null
) {
  return {
    type: 'stream_event',
    parent_tool_use_id: parentToolUseId,
    event: {
      type: 'message_start',
      message: {
        usage: {
          input_tokens: 2,
          cache_read_input_tokens: usage.read,
          cache_creation_input_tokens: usage.written,
          cache_creation: {
            ephemeral_1h_input_tokens: usage.ttl === '1h' ? usage.written : 0,
            ephemeral_5m_input_tokens: usage.ttl === '5m' ? usage.written : 0
          }
        }
      }
    }
  }
}

describe('idle compaction timing from the prompt cache Claude reports', () => {
  it('compacts a large one-hour cache at 90% of its life, counted from the last request', () => {
    const clock = new ClaudePromptCacheClock()
    clock.observe(messageStart({ read: 150_000, written: 60_000, ttl: '1h' }), 1_000)
    // A request served wholly from cache writes nothing but renews the lifetime it read.
    clock.observe(messageStart({ read: 210_000, written: 0, ttl: null }), 5_000)
    // A subagent's requests keep their own cache, not the chat's.
    clock.observe(messageStart({ read: 0, written: 9_000, ttl: '5m' }, 'toolu_1'), 9_000)
    expect(idleCompactionDue(clock.current)).toEqual({
      dueAt: 5_000 + 3_240_000,
      expiresAt: 5_000 + 3_600_000
    })
  })

  it('forgets the cache once a request neither read nor wrote it', () => {
    const clock = new ClaudePromptCacheClock()
    clock.observe(messageStart({ read: 150_000, written: 60_000, ttl: '1h' }), 0)
    clock.observe(messageStart({ read: 0, written: 0, ttl: null }), 4_000_000)
    expect(idleCompactionDue(clock.current)).toBeNull()
  })

  it('leaves five-minute caches and contexts under 200k tokens alone', () => {
    const short = new ClaudePromptCacheClock()
    short.observe(messageStart({ read: 250_000, written: 1_000, ttl: '5m' }), 0)
    expect(idleCompactionDue(short.current)).toBeNull()
    const small = new ClaudePromptCacheClock()
    small.observe(messageStart({ read: 150_000, written: 1_000, ttl: '1h' }), 0)
    expect(idleCompactionDue(small.current)).toBeNull()
  })
})
