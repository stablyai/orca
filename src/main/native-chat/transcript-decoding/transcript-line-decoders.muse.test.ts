import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { NativeChatMessage } from '../../../shared/native-chat/native-chat-types'
import { nativeChatDecodedMessages } from './transcript-decoded-line'
import { decodeMuseTranscriptLine } from './transcript-line-decoders-muse'
import { decodeMuseTurnLifecycle } from './transcript-turn-lifecycle-muse'

// Muse Code 1.4.14 TUI session: approved bash, request_user_input, denied bash, Esc interrupt.
// Reasoning ciphertext redacted and the workspace path scrubbed; everything else is verbatim.
const FIXTURE_LINES = readFileSync(join(__dirname, 'muse-1.4.14-session.jsonl'), 'utf8')
  .split('\n')
  .filter((line) => line.trim() !== '')

function summary(message: NativeChatMessage): unknown[] {
  return [
    message.role,
    ...message.blocks.map((block) => {
      if (block.type === 'text') {
        return block.text
      }
      if (block.type === 'tool-call') {
        return { call: block.name, input: block.input, callId: block.callId }
      }
      if (block.type === 'tool-result') {
        return { output: block.output, isError: block.isError, callId: block.callId }
      }
      return block.type
    })
  ]
}

describe('decodeMuseTranscriptLine', () => {
  const messages = FIXTURE_LINES.flatMap(
    (line, index) => decodeMuseTranscriptLine(line, `f${index}`) ?? []
  )

  it('renders the conversation and skips runtime bookkeeping', () => {
    expect(messages.map(summary)).toEqual([
      ['user', 'Use the bash tool to run: touch approved.txt . Then reply ok.'],
      ['assistant', 'Running your touch command.'],
      [
        'assistant',
        {
          call: 'bash',
          input: { command: 'touch approved.txt', description: 'Create approved.txt marker file' },
          callId: 'call_01a1afb40aa6700c98639d87996a76d4'
        }
      ],
      ['tool', { output: '', isError: undefined, callId: 'call_01a1afb40aa6700c98639d87996a76d4' }],
      ['assistant', 'ok'],
      [
        'assistant',
        {
          call: 'request_user_input',
          input: {
            questions: [
              {
                header: 'Color',
                id: 'fav_color',
                options: [{ label: 'Red' }, { label: 'Blue' }, { label: 'Green' }],
                question: 'What is your favorite color?'
              }
            ]
          },
          callId: 'call_01a1afb4d0ba7273aa991ecd682d34a7'
        }
      ],
      [
        'tool',
        {
          output: '{"status":"answered","answers":[{"id":"fav_color","selected_label":"Blue"}]}',
          isError: undefined,
          callId: 'call_01a1afb4d0ba7273aa991ecd682d34a7'
        }
      ],
      [
        'assistant',
        {
          call: 'bash',
          input: {
            command: 'sleep 30 && echo slow',
            description: 'Run delayed echo command',
            yield_time_ms: 40000
          },
          callId: 'call_01a1afb672c47064a43a19902a669d47'
        }
      ],
      [
        'tool',
        {
          output:
            "tool denied: approval aborted\nThe user rejected this action. Don't retry it unless they ask.",
          isError: true,
          callId: 'call_01a1afb672c47064a43a19902a669d47'
        }
      ],
      ['system', 'Conversation interrupted']
    ])
  })

  it('marks 1.5.5 results that failed, timed out or never ran, and unwraps background ones', () => {
    const envelope = (fields: object) => JSON.stringify({ chunk_id: 'exec-1-1', ...fields })
    const results = [
      envelope({ exit_code: 3, terminal_status: 'failed', output: 'no such file' }),
      envelope({ terminal_status: 'timed_out', output: 'partial' }),
      envelope({ execution_state: 'background_running', model_guidance: 'wait', output: '' }),
      'tool failed: Blocked',
      'tool unavailable: unknown tool `x`',
      'tool cancelled',
      'tool cancelled is what the file says'
    ].map((text, index) => ({ tool_call_id: `call_${index}`, text }))
    const [decoded] = nativeChatDecodedMessages(
      decodeMuseTranscriptLine(
        JSON.stringify({
          id: 'r1',
          payload_type: 'runtime.session',
          payload: { kind: 'run', event: { kind: 'tool_result_batch_committed', results } }
        }),
        'f'
      )
    )
    expect(
      decoded?.blocks.map((block) => block.type === 'tool-result' && [block.output, block.isError])
    ).toEqual([
      ['no such file', true],
      ['partial', true],
      ['', undefined],
      ['tool failed: Blocked', true],
      ['tool unavailable: unknown tool `x`', true],
      ['tool cancelled', true],
      ['tool cancelled is what the file says', undefined]
    ])
  })

  it('shows why a run failed, which no other record says', () => {
    const [decoded] = nativeChatDecodedMessages(
      decodeMuseTranscriptLine(
        JSON.stringify({
          id: 'r1',
          payload: {
            kind: 'run',
            event: { kind: 'terminal', terminal: 'failed', reason: 'Subscription quota exhausted.' }
          }
        }),
        'f'
      )
    )
    expect(decoded).toMatchObject({
      role: 'system',
      blocks: [{ type: 'text', text: 'Subscription quota exhausted.', tone: 'error' }]
    })
  })

  it('reads turn boundaries from runs, not from the tasks inside them', () => {
    const boundary = (payload: object) =>
      JSON.stringify({ id: 'r1', recorded_at: 1798070682561163, payload })
    const run = (event: object) => boundary({ kind: 'run', run_id: 'run-1', event })
    const cancelled = run({ kind: 'terminal', terminal: 'cancelled' })
    const at = { turnId: 'run-1', timestamp: 1798070682561 }
    expect(decodeMuseTurnLifecycle(run({ kind: 'started' }), 'f')).toEqual({
      state: 'working',
      ...at
    })
    expect(
      decodeMuseTurnLifecycle(run({ kind: 'terminal', terminal: 'completed' }), 'f')?.state
    ).toBe('completed')
    expect(
      decodeMuseTurnLifecycle(JSON.stringify({ children: [{ record_json: cancelled }] }), 'f')
    ).toEqual({ state: 'interrupted', ...at })
    expect(
      decodeMuseTurnLifecycle(boundary({ kind: 'task', event: { kind: 'started' } }), 'f')
    ).toBeNull()
  })

  it('stamps rows with recorded_at converted from microseconds', () => {
    expect(messages[0]?.timestamp).toBe(1793949171954)
  })

  it('unwraps children of retained frames and keeps text untrimmed', () => {
    const child = JSON.stringify({
      id: 'child-1',
      recorded_at: 1793949171954000,
      payload_type: 'runtime.user_intent.accepted',
      payload: { refill_blocks: [{ text: '  hi\n' }, { text: '   ' }] }
    })
    const frame = JSON.stringify({ retained_frame: 'x', children: [{ record_json: child }] })
    const [decoded] = nativeChatDecodedMessages(decodeMuseTranscriptLine(frame, 'fallback'))
    expect(decoded?.id).toBe('child-1')
    expect(decoded?.role).toBe('user')
    expect(decoded?.blocks).toEqual([{ type: 'text', text: '  hi\n' }])
  })

  it('emits one message per child so mixed roles in a frame are all preserved', () => {
    const rec = (id: string, payload: object) =>
      JSON.stringify({
        id,
        recorded_at: 1793949171954000,
        payload_type: 'runtime.session',
        payload
      })
    const assistant = (id: string, text: string) =>
      rec(id, { kind: 'run', event: { kind: 'assistant_message_committed', text } })
    const frame = JSON.stringify({
      children: [
        { record_json: assistant('a1', 'one') },
        { record_json: '{not json' },
        {
          record_json: JSON.stringify({
            id: 'u1',
            recorded_at: 1793949171954000,
            payload_type: 'runtime.user_intent.accepted',
            payload: { refill_blocks: [{ text: 'q' }] }
          })
        },
        { record_json: assistant('a2', 'two') }
      ]
    })
    const decoded = nativeChatDecodedMessages(decodeMuseTranscriptLine(frame, 'fallback'))
    expect(decoded.map((m) => [m.id, m.role])).toEqual([
      ['a1', 'assistant'],
      ['u1', 'user'],
      ['a2', 'assistant']
    ])
  })

  it('skips frames whose children carry no conversation and blank assistant text', () => {
    const blank = JSON.stringify({
      id: 'b',
      payload_type: 'runtime.session',
      payload: { kind: 'run', event: { kind: 'assistant_message_committed', text: '  \n' } }
    })
    expect(
      decodeMuseTranscriptLine(JSON.stringify({ children: [{ record_json: blank }] }), 'f')
    ).toBe(null)
    expect(decodeMuseTranscriptLine(JSON.stringify({ children: [] }), 'f')).toBe(null)
  })
})
