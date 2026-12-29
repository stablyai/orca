import { Readable } from 'node:stream'
import { describe, expect, it } from 'vitest'
import {
  attachContinuation,
  RelayedProviderContinuation
} from '../../provider-relay/relayed-provider-continuation'
import { RelayedProviderOutput } from '../../provider-relay/relayed-provider-output'
import {
  CLAUDE_RELAY_CONTINUATION_KEY,
  createClaudeStreamedBlockRegistry
} from '../structured/journal/claude-streamed-block-identity'
import { claudeRelayAckFloor } from './claude-relay-ack-floor'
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

  it('retires the continuation on an out-of-order result before a queued turn launches a background child', async () => {
    const stdout = new Readable({ read() {} })
    stdout.setEncoding('utf8')
    const floor = claudeRelayAckFloor()
    const acks: { seq: number; keepFrom?: number; flags?: unknown }[] = []
    const output = new RelayedProviderOutput({
      stdout,
      ackFloor: floor,
      durable: async () => true,
      ack: async (seq, keepFrom, flags) => {
        acks.push({
          seq,
          ...(keepFrom === undefined ? {} : { keepFrom }),
          ...(flags === undefined ? {} : { flags })
        })
        return { ackedThrough: keepFrom === undefined ? seq : keepFrom - 1 }
      },
      scheduleAck: () => () => {}
    })
    output.recordTaking.claim()
    output.continueWith(
      attachContinuation(CLAUDE_RELAY_ITEM_CONTINUATION, 'r1', 4, {
        replayThroughSeq: 7,
        pending: [],
        maxClientRequestId: null,
        initializeResultSent: true,
        stderrTail: '',
        exit: null,
        truncatedThrough: 4,
        openWork: { turn: [['s']] }
      })
    )
    let seq = 5
    const send = (frame: string) => {
      output.line('relayData', seq++, frame)
      output.recordTaking.taken()
    }
    // Seq 5..6: cut foreground child delta (never stopped) whose launching tool returns.
    send(
      JSON.stringify({
        type: 'stream_event',
        event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'hi' } },
        session_id: 's',
        parent_tool_use_id: 'fg1',
        uuid: 'u5'
      })
    )
    send(
      JSON.stringify({
        type: 'user',
        message: { content: [{ type: 'tool_result', tool_use_id: 'fg1', content: 'ok' }] },
        session_id: 's'
      })
    )
    // Seq 7..8: another session's out-of-order result keeps the continuation active.
    send(JSON.stringify({ duration_api_ms: 100, session_id: 'other', type: 'result' }))
    send(delta('u8', 'lo'))
    // Seq 9: matching out-of-order result ends Turn 1 with no idle before queued Turn 2.
    send(
      JSON.stringify({
        duration_api_ms: 6803,
        stop_reason: 'end_turn',
        session_id: 's',
        type: 'result'
      })
    )
    // Seq 10..14: queued Turn 2 runs a full root turn that launches a background child.
    send(
      JSON.stringify({
        type: 'stream_event',
        event: { type: 'message_start', message: { id: 'msg_2' } },
        ...scope,
        uuid: 'u10'
      })
    )
    send(
      JSON.stringify({
        type: 'assistant',
        message: { id: 'msg_2', content: [{ type: 'tool_use', id: 'bg2', name: 'Agent' }] },
        ...scope,
        uuid: 'u11'
      })
    )
    send(
      JSON.stringify({
        type: 'stream_event',
        event: { type: 'message_stop' },
        ...scope,
        uuid: 'u12'
      })
    )
    send(
      JSON.stringify({
        type: 'system',
        subtype: 'task_started',
        task_id: 'k2',
        tool_use_id: 'bg2',
        is_backgrounded: true,
        session_id: 's'
      })
    )
    send(
      JSON.stringify({
        type: 'user',
        message: { content: [{ type: 'tool_result', tool_use_id: 'bg2', content: 'launched' }] },
        session_id: 's'
      })
    )
    // Seq 15: unstreamed background child message must pass unmodified without pinning ackFloor.
    send(
      JSON.stringify({
        type: 'assistant',
        message: { id: 'msg_bg2', content: [{ type: 'text', text: 'working' }] },
        session_id: 's',
        parent_tool_use_id: 'bg2',
        uuid: 'u15'
      })
    )
    await output.settle(false)
    // Seq 16..18: Turn 2 ends, session goes idle, and the background child sends another message.
    send(
      JSON.stringify({
        duration_api_ms: 8819,
        stop_reason: 'end_turn',
        session_id: 's',
        type: 'result'
      })
    )
    await output.settle(false)
    send(
      JSON.stringify({
        type: 'system',
        subtype: 'session_state_changed',
        state: 'idle',
        session_id: 's'
      })
    )
    send(
      JSON.stringify({
        type: 'assistant',
        message: { id: 'msg_bg2_2', content: [{ type: 'text', text: 'still working' }] },
        session_id: 's',
        parent_tool_use_id: 'bg2',
        uuid: 'u18'
      })
    )
    await output.settle(false)
    output.stop()
    const emitted = String(stdout.read() ?? '')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
    expect(emitted[3][CLAUDE_RELAY_CONTINUATION_KEY]).toBe('relay:r1:8')
    expect(emitted[10][CLAUDE_RELAY_CONTINUATION_KEY]).toBeUndefined()
    expect(acks).toEqual([{ seq: 15 }, { seq: 16 }, { seq: 18 }])
  })

  it('ignores nested result payloads and still settles a system task notification', () => {
    const continuation = new RelayedProviderContinuation(
      CLAUDE_RELAY_ITEM_CONTINUATION,
      'r1',
      4,
      6,
      new Set(['["s"]', '["t1"]'])
    )
    continuation.lines(5, delta('u5', 'lo'), undefined)
    continuation.lines(
      6,
      JSON.stringify({
        type: 'assistant',
        message: { content: [{ type: 'tool_use', id: 'tu1', input: { type: 'result' } }] },
        ...scope
      }),
      undefined
    )
    expect(continuation.done).toBe(false)
    continuation.lines(
      7,
      JSON.stringify({
        type: 'system',
        subtype: 'task_notification',
        task_id: 't1',
        session_id: 's',
        summary: { note: 'session_state_changed', state: 'idle', nested: { type: 'result' } }
      }),
      undefined
    )
    expect(continuation.done).toBe(false)
    continuation.lines(8, JSON.stringify({ type: 'result', session_id: 's' }), undefined)
    expect(continuation.done).toBe(true)
  })
})
