import { describe, expect, it } from 'vitest'
import { RelayedProviderContinuation } from '../../provider-relay/relayed-provider-continuation'
import { createClaudeStreamedBlockRegistry } from '../structured/journal/claude-streamed-block-identity'
import { CLAUDE_RELAY_ITEM_CONTINUATION } from './claude-relay-continuation'

const scope = { session_id: 's', parent_tool_use_id: null }
const delta = (uuid: string, text: string) =>
  JSON.stringify({
    type: 'stream_event',
    event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
    ...scope,
    uuid
  })

describe('a Claude reply a cut replay starts inside', () => {
  it('streams under a stable continuation row, and its final lands on the saved row', () => {
    // Seq 1..4 were dropped at the daemon's cap: message_start of msg_1 is gone.
    const continuation = new RelayedProviderContinuation(CLAUDE_RELAY_ITEM_CONTINUATION, 'r1', 4, 6)
    const blocks = createClaudeStreamedBlockRegistry()
    const replayed = [delta('u5', 'lo'), delta('u6', ' world')].flatMap((line, at) =>
      continuation.lines(5 + at, line, undefined)
    )
    const streamed = replayed.map((line) => blocks.observe(JSON.parse(line)))
    expect(streamed.map((each) => each?.identity)).toEqual([
      { provider: 'claude', sessionId: 's', uuid: 'block:relay:r1:5:0' },
      { provider: 'claude', sessionId: 's', uuid: 'block:relay:r1:5:0' }
    ])
    const final = blocks.reconcile({ sessionId: 's', parentToolUseId: null, messageId: 'msg_1' })
    expect(final?.identity).toEqual({ provider: 'claude', sessionId: 's', uuid: 'block:msg_1:0' })
    expect(final?.retired).toEqual({
      provider: 'claude',
      sessionId: 's',
      uuid: 'block:relay:r1:5:0'
    })
  })

  // A gateway that answers every message with one id: a later message under it is another one.
  it('names no source block for a later message under the id its final moved onto', () => {
    const continuation = new RelayedProviderContinuation(CLAUDE_RELAY_ITEM_CONTINUATION, 'r1', 4, 6)
    const blocks = createClaudeStreamedBlockRegistry()
    for (const line of continuation.lines(5, delta('u5', 'lo'), undefined)) {
      blocks.observe(JSON.parse(line))
    }
    const final = { sessionId: 's', parentToolUseId: null, messageId: 'msg_gw' }
    expect(blocks.reconcile(final)?.identity).toEqual({
      provider: 'claude',
      sessionId: 's',
      uuid: 'block:msg_gw:0'
    })
    const stream = (uuid: string, event: Record<string, unknown>) =>
      blocks.observe({ type: 'stream_event', event, ...scope, uuid })
    stream('u7', { type: 'message_start', message: { id: 'msg_gw' } })
    const next = stream('u8', {
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'text_delta', text: 'again' }
    })
    expect(next?.identity).toEqual({ provider: 'claude', sessionId: 's', uuid: 'u8' })
    expect(blocks.reconcile(final)).toEqual({
      index: 0,
      retired: { provider: 'claude', sessionId: 's', uuid: 'u8' }
    })
  })

  // The CLI writes `duration_api_ms` first on a result; other frames can carry the same bytes nested.
  it('ends the turn on a result in any key order, but not on one nested in another frame', () => {
    const settles = (frame: object) =>
      CLAUDE_RELAY_ITEM_CONTINUATION.settles?.(JSON.stringify(frame))
    expect(settles({ duration_api_ms: 6803, session_id: 's', type: 'result' })).toBe('["s"]')
    const input = { type: 'result', note: 'session_state_changed', state: 'idle' }
    const message = { content: [{ type: 'tool_use', id: 'tu1', input }] }
    expect(settles({ type: 'assistant', message, ...scope })).toBeNull()
    const task = { type: 'system', subtype: 'task_notification', task_id: 't1', session_id: 's' }
    expect(settles({ ...task, summary: input })).toBe('["t1"]')
  })
})
