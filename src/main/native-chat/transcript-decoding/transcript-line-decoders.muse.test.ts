import { readFileSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import { decodeJsonlReplacementItems } from '../agent-session-journal/history-import/journal-jsonl-import'
import { LEGACY_IMPORT_BLOCK_LIMITS } from '../agent-session-journal/history-import/journal-transcript-import-limits'
import { nativeChatDecodedMessages } from './transcript-decoded-line'
import {
  createMuseTranscriptImportDecoder,
  decodeMuseTranscriptLine
} from './transcript-line-decoders-muse'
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
})

const tempDirs: string[] = []
afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

function museLine(
  id: string,
  recordedAt: number,
  payloadType: string,
  payload: Record<string, unknown>
): string {
  return JSON.stringify({
    schema_version: 1,
    id,
    stream: { kind: 'session', id: '01a2d1c2-ca3e-7823-ac86-c3582e70e55c' },
    record_type: 'event',
    durability: 'durable',
    causation_id: null,
    payload_type: payloadType,
    payload_schema_version: 1,
    recorded_at: recordedAt,
    payload
  })
}

function museRunEvent(
  id: string,
  recordedAt: number,
  runId: string,
  event: Record<string, unknown>
): string {
  return museLine(id, recordedAt, 'runtime.session', { kind: 'run', run_id: runId, event })
}

function museSkillBodyEvent(id: string, recordedAt: number, runId: string): string {
  return museRunEvent(id, recordedAt, runId, {
    kind: 'model_user_messages',
    messages: [
      '<system-reminder source="skill-body">\nEXPANDED_SKILL_INSTRUCTIONS\n</system-reminder>'
    ]
  })
}

async function importMuseLines(lines: string[]) {
  const dir = await mkdtemp(join(tmpdir(), 'muse-skill-import-'))
  tempDirs.push(dir)
  const filePath = join(dir, 'session.jsonl')
  await writeFile(filePath, `${lines.join('\n')}\n`)
  return decodeJsonlReplacementItems({
    filePath,
    transcriptAgent: 'muse',
    agent: 'muse',
    sessionId: '01a2d1c2-ca3e-7823-ac86-c3582e70e55c',
    limits: LEGACY_IMPORT_BLOCK_LIMITS
  })
}

function itemSummary(
  result: Awaited<ReturnType<typeof importMuseLines>>
): { role: string; text: string; recordId: string | null; observedAt: number | undefined }[] {
  return result.items.map((item) => ({
    role: item.body.kind === 'message' ? item.body.role : item.body.kind,
    text:
      item.body.kind === 'message'
        ? item.body.blocks
            .filter((b): b is Extract<typeof b, { type: 'text' }> => b.type === 'text')
            .map((b) => b.text)
            .join('\n')
        : '',
    recordId: item.identity.provider === 'legacy' ? item.identity.recordId : null,
    observedAt: item.observedAt
  }))
}

describe('Muse history import for skill turns', () => {
  it.each([
    {
      name: '1.5.5 skill without user_prompt_display',
      runId: '01a2d1c2-bf27-7884-938f-e219790c4a53',
      startedPrompt: '/claude-home ARG_TEST\nNEXT /agents-home',
      displayPrompt: undefined,
      images: undefined,
      expected: '/claude-home ARG_TEST\nNEXT /agents-home'
    },
    {
      name: '1.5.5 skill with verbatim user_prompt_display',
      runId: '01a2d1c2-c4d1-7dc0-9727-9fa2d758e6bd',
      startedPrompt: '/claude-home ARG_TEST\nNEXT /agents-home',
      displayPrompt: '/claude-home    ARG_TEST\nNEXT /agents-home',
      images: undefined,
      expected: '/claude-home    ARG_TEST\nNEXT /agents-home'
    },
    {
      name: '1.5.5 skill with images and no turn_submit (leading image labels)',
      runId: '01a2d1c2-d022-7300-8ff4-d0ea0e32a133',
      startedPrompt: '[Image #1] [Image #2] /claude-home ARG_TEST\nNEXT /agents-home',
      displayPrompt: '/claude-home    ARG_TEST\nNEXT /agents-home',
      images: [
        { media_type: 'image/png', width: 3, height: 3 },
        { media_type: 'image/png', width: 3, height: 3 }
      ],
      expected: '/claude-home    ARG_TEST\nNEXT /agents-home'
    },
    {
      name: '1.5.5 skill with image label fallback when user_prompt_display is absent',
      runId: '01a2d1c2-ca78-7a74-bf41-53607f8d09b6',
      startedPrompt: '[Image #1] /claude-home ARG_TEST',
      displayPrompt: undefined,
      images: [{ media_type: 'image/png', width: 3, height: 3 }],
      expected: '[Image #1] /claude-home ARG_TEST'
    },
    {
      name: '1.4.25 skill with trailing image labels and verbatim user_prompt_display',
      runId: '01a2d1c3-5da9-7fb3-a5ca-20c8316e4c03',
      startedPrompt: '/claude-home ARG_TEST\nNEXT /agents-home [Image #1] [Image #2]',
      displayPrompt: '/claude-home    ARG_TEST\nNEXT /agents-home',
      images: undefined,
      expected: '/claude-home    ARG_TEST\nNEXT /agents-home'
    }
  ])(
    'recovers one user row before the reply for $name without leaking skill instructions',
    async ({ runId, startedPrompt, displayPrompt, images, expected }) => {
      const startAt = 1798815533690665
      const lines = [
        museRunEvent('start-1', startAt, runId, {
          kind: 'started',
          prompt: startedPrompt,
          ...(images ? { images } : {})
        }),
        ...(displayPrompt
          ? [
              museRunEvent('display-1', startAt + 400, runId, {
                kind: 'user_prompt_display',
                prompt: displayPrompt
              })
            ]
          : []),
        museSkillBodyEvent('model-1', startAt + 600, runId),
        museLine('task-1', startAt + 800, 'runtime.session', {
          kind: 'task',
          run_id: runId,
          task_id: 't1',
          event: { kind: 'started', task_id: 't1' }
        }),
        museRunEvent('reply-1', startAt + 15000, runId, {
          kind: 'assistant_message_committed',
          text: 'OK'
        }),
        museRunEvent('term-1', startAt + 20000, runId, {
          kind: 'terminal',
          terminal: 'completed',
          reason: null
        })
      ]
      const result = await importMuseLines(lines)
      expect(result.sourceEmpty).toBe(false)
      expect(itemSummary(result)).toEqual([
        { role: 'user', text: expected, recordId: 'start-1', observedAt: 1798815533690 },
        { role: 'assistant', text: 'OK', recordId: 'reply-1', observedAt: 1798815533705 }
      ])
    }
  )

  it('keeps accepted intent authoritative, preserves repeated identical runs, ignores non-slash runs without intent, and flushes at EOF', async () => {
    const t0 = 1798815529334000
    const lines = [
      // Plain text starting with a slash and distinct displayText: accepted intent + started + user_prompt_display -> exactly one row.
      museLine('intent-1', t0, 'runtime.user_intent.accepted', {
        intent_id: 'run-plain',
        refill_blocks: [{ kind: 'text', text: '/claude-home    ARG_TEST\nNEXT /agents-home' }],
        model_messages: [
          { content: [{ kind: 'text', text: '/claude-home ARG_TEST\nNEXT /agents-home' }] }
        ]
      }),
      museRunEvent('start-plain', t0 + 1000, 'run-plain', {
        kind: 'started',
        prompt: '/claude-home ARG_TEST\nNEXT /agents-home'
      }),
      museRunEvent('disp-plain', t0 + 1500, 'run-plain', {
        kind: 'user_prompt_display',
        prompt: '/claude-home    ARG_TEST\nNEXT /agents-home'
      }),
      museRunEvent('reply-plain', t0 + 2000, 'run-plain', {
        kind: 'assistant_message_committed',
        text: 'Plain reply'
      }),
      museRunEvent('term-plain', t0 + 2500, 'run-plain', {
        kind: 'terminal',
        terminal: 'completed'
      }),

      // Non-slash run without accepted intent or display prompt adds no user row.
      museRunEvent('start-bg', t0 + 3000, 'run-bg', {
        kind: 'started',
        prompt: 'Summarize the session'
      }),
      museRunEvent('reply-bg', t0 + 3500, 'run-bg', {
        kind: 'assistant_message_committed',
        text: 'Summary'
      }),
      museRunEvent('term-bg', t0 + 4000, 'run-bg', { kind: 'terminal', terminal: 'completed' }),

      // Two repeated identical skill runs keep both rows.
      museRunEvent('start-r1', t0 + 5000, 'run-skill-1', { kind: 'started', prompt: '/review' }),
      museRunEvent('reply-r1', t0 + 5500, 'run-skill-1', {
        kind: 'assistant_message_committed',
        text: 'First review'
      }),
      museRunEvent('term-r1', t0 + 6000, 'run-skill-1', {
        kind: 'terminal',
        terminal: 'completed'
      }),

      // Retained frame carrying previous assistant + next skill start keeps child position identity.
      JSON.stringify({
        retained_frame: 'batch',
        children: [
          {
            record_json: museRunEvent('reply-r1b', t0 + 6200, 'run-skill-1', {
              kind: 'assistant_message_committed',
              text: 'Follow-up note'
            })
          },
          {
            record_json: museRunEvent('start-r2', t0 + 7000, 'run-skill-2', {
              kind: 'started',
              prompt: '/review'
            })
          }
        ]
      }),
      museRunEvent('disp-r2', t0 + 7500, 'run-skill-2', {
        kind: 'user_prompt_display',
        prompt: '/review   again'
      })
      // EOF right after display prompt, before any reply.
    ]
    const result = await importMuseLines(lines)
    expect(itemSummary(result)).toEqual([
      {
        role: 'user',
        text: '/claude-home    ARG_TEST\nNEXT /agents-home',
        recordId: 'intent-1',
        observedAt: 1798815529334
      },
      {
        role: 'assistant',
        text: 'Plain reply',
        recordId: 'reply-plain',
        observedAt: 1798815529336
      },
      { role: 'assistant', text: 'Summary', recordId: 'reply-bg', observedAt: 1798815529337 },
      { role: 'user', text: '/review', recordId: 'start-r1', observedAt: 1798815529339 },
      { role: 'assistant', text: 'First review', recordId: 'reply-r1', observedAt: 1798815529339 },
      { role: 'assistant', text: 'Follow-up note', recordId: '#11', observedAt: 1798815529340 },
      { role: 'user', text: '/review   again', recordId: '#11#1', observedAt: 1798815529341 }
    ])
  })

  it('bounds pending skill candidates to maxPendingBytes and keeps decodeMuseTranscriptLine stateless', () => {
    const started1 = museRunEvent('s1', 1798815530000000, 'run-1', {
      kind: 'started',
      prompt: `/skill ${'a'.repeat(80)}`
    })
    const started2 = museRunEvent('s2', 1798815531000000, 'run-2', {
      kind: 'started',
      prompt: `/skill ${'b'.repeat(80)}`
    })
    const display2 = museRunEvent('d2', 1798815531100000, 'run-2', {
      kind: 'user_prompt_display',
      prompt: '/skill   final'
    })
    // Stateless tail/watch line reader does not emit rows for started or user_prompt_display.
    expect(decodeMuseTranscriptLine(started1, 'f1')).toBeNull()
    expect(decodeMuseTranscriptLine(display2, 'f2')).toBeNull()

    const emitted: { id: string; text: string; recordId: string }[] = []
    const decoder = createMuseTranscriptImportDecoder<string>(120, (message, identity) => {
      const text = message.blocks[0]?.type === 'text' ? message.blocks[0].text : ''
      emitted.push({ id: message.id, text, recordId: identity })
    })
    decoder.decodeLine(started1, 'f1', (id) => id)
    decoder.decodeLine(started2, 'f2', (id) => id)
    expect(decoder.pendingBytes()).toBeLessThanOrEqual(120)
    decoder.decodeLine(display2, 'f3', (id) => id)
    decoder.flush()
    expect(decoder.pendingBytes()).toBe(0)
    expect(emitted).toEqual([{ id: 's2', text: '/skill   final', recordId: 's2' }])
  })
})
