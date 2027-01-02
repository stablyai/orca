import { readFileSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import { decodeJsonlReplacementItems } from '../agent-session-journal/history-import/journal-jsonl-import'
import { LEGACY_IMPORT_BLOCK_LIMITS } from '../agent-session-journal/history-import/journal-transcript-import-limits'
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

const AT = 1798815533690665
const IMG = { media_type: 'image/png', width: 3, height: 3 }
const SKILL_NORM = '/claude-home ARG_TEST\nNEXT /agents-home'
const SKILL_DISP = '/claude-home    ARG_TEST\nNEXT /agents-home'

const museRecord = (id: string, payloadType: string, payload: Record<string, unknown>, dt = 0) =>
  JSON.stringify({ id, recorded_at: AT + dt, payload_type: payloadType, payload })
const runLine = (id: string, runId: string, event: Record<string, unknown>, dt = 0) =>
  museRecord(id, 'runtime.session', { kind: 'run', run_id: runId, event }, dt)
const started = (id: string, runId: string, prompt: string, images?: (typeof IMG)[]) =>
  runLine(id, runId, { kind: 'started', prompt, ...(images ? { images } : {}) })
const display = (id: string, runId: string, prompt: string) =>
  runLine(id, runId, { kind: 'user_prompt_display', prompt }, 400)
const reply = (id: string, runId: string, text: string, dt = 1000) =>
  runLine(id, runId, { kind: 'assistant_message_committed', text }, dt)
const accepted = (id: string, intentId: string, text: string, modelText = text) =>
  museRecord(id, 'runtime.user_intent.accepted', {
    intent_id: intentId,
    refill_blocks: [{ kind: 'text', text }],
    model_messages: [{ content: [{ kind: 'text', text: modelText }] }]
  })

const tempDirs: string[] = []
afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function importMuse(
  lines: string[],
  decodedMessageIdentities?: true
): Promise<[string, string, string | null][]> {
  const dir = await mkdtemp(join(tmpdir(), 'muse-skill-import-'))
  tempDirs.push(dir)
  const filePath = join(dir, 'session.jsonl')
  await writeFile(filePath, `${lines.join('\n')}\n`)
  const result = await decodeJsonlReplacementItems({
    filePath,
    transcriptAgent: 'muse',
    agent: 'muse',
    sessionId: '01a2d1c2-ca3e-7823-ac86-c3582e70e55c',
    decodedMessageIdentities,
    limits: LEGACY_IMPORT_BLOCK_LIMITS
  })
  return result.items.map((item): [string, string, string | null] => [
    item.body.kind === 'message' ? item.body.role : item.body.kind,
    item.body.kind === 'message'
      ? item.body.blocks.map((b) => (b.type === 'text' ? b.text : b.type)).join('\n')
      : '',
    item.identity.provider === 'legacy' ? item.identity.recordId : null
  ])
}

describe('Muse history import for skill turns', () => {
  it.each([
    [
      'skill alone',
      [
        started('s1', 'r1', SKILL_NORM),
        runLine('m1', 'r1', {
          kind: 'model_user_messages',
          messages: ['<system-reminder source="skill-body">EXPANDED</system-reminder>']
        }),
        museRecord('k1', 'runtime.session', {
          kind: 'task',
          run_id: 'r1',
          task_id: 't1',
          event: { kind: 'started', task_id: 't1' }
        }),
        reply('a1', 'r1', 'OK.'),
        runLine('e1', 'r1', { kind: 'terminal', terminal: 'completed' }, 2000)
      ],
      [
        ['user', SKILL_NORM, 's1'],
        ['assistant', 'OK.', 'a1']
      ]
    ],
    [
      'skill with other spacing',
      [started('s1', 'r1', SKILL_NORM), display('d1', 'r1', SKILL_DISP), reply('a1', 'r1', 'OK.')],
      [
        ['user', SKILL_DISP, 's1'],
        ['assistant', 'OK.', 'a1']
      ]
    ],
    [
      '1.5.5 skill with one image (leading label)',
      [
        started('s1', 'r1', `[Image #1] ${SKILL_NORM}`, [IMG]),
        display('d1', 'r1', SKILL_DISP),
        reply('a1', 'r1', 'OK.')
      ],
      [
        ['user', SKILL_DISP, 's1'],
        ['assistant', 'OK.', 'a1']
      ]
    ],
    [
      '1.5.5 skill with two images (leading labels)',
      [
        started('s1', 'r1', `[Image #1] [Image #2] ${SKILL_NORM}`, [IMG, IMG]),
        display('d1', 'r1', SKILL_DISP),
        reply('a1', 'r1', 'OK.')
      ],
      [
        ['user', SKILL_DISP, 's1'],
        ['assistant', 'OK.', 'a1']
      ]
    ],
    [
      '1.4.25 skill with one image (trailing label)',
      [
        started('s1', 'r1', `${SKILL_NORM} [Image #1]`),
        display('d1', 'r1', SKILL_DISP),
        reply('a1', 'r1', 'OK.')
      ],
      [
        ['user', SKILL_DISP, 's1'],
        ['assistant', 'OK.', 'a1']
      ]
    ],
    [
      '1.4.25 skill with two images (trailing labels)',
      [
        started('s1', 'r1', `${SKILL_NORM} [Image #1] [Image #2]`),
        display('d1', 'r1', SKILL_DISP),
        reply('a1', 'r1', 'OK.')
      ],
      [
        ['user', SKILL_DISP, 's1'],
        ['assistant', 'OK.', 'a1']
      ]
    ],
    [
      'plain turn (one row, unchanged)',
      [accepted('i1', 'r1', SKILL_NORM), started('s1', 'r1', SKILL_NORM), reply('a1', 'r1', 'OK.')],
      [
        ['user', SKILL_NORM, 'i1'],
        ['assistant', 'OK.', 'a1']
      ]
    ],
    [
      'plain turn with display text (one row, unchanged)',
      [
        accepted('i1', 'r1', SKILL_DISP, SKILL_NORM),
        started('s1', 'r1', SKILL_NORM),
        display('d1', 'r1', SKILL_DISP),
        reply('a1', 'r1', 'OK.')
      ],
      [
        ['user', SKILL_DISP, 'i1'],
        ['assistant', 'OK.', 'a1']
      ]
    ],
    [
      'accepted intent without refill text suppresses its matching start',
      [
        accepted('i1', 'r1', '', '/do it'),
        started('s1', 'r1', '/do it'),
        display('d1', 'r1', '/do    it'),
        reply('a1', 'r1', 'hello')
      ],
      [['assistant', 'hello', 'a1']]
    ],
    [
      'two skill turns in a row',
      [
        started('s1', 'r1', '/review one'),
        started('s2', 'r2', '/review two'),
        display('d2', 'r2', '/review   two'),
        reply('a2', 'r2', 'OK.')
      ],
      [
        ['user', '/review one', 's1'],
        ['user', '/review   two', 's2'],
        ['assistant', 'OK.', 'a2']
      ]
    ],
    [
      'skill at EOF with no answer',
      [started('s1', 'r1', '[Image #1] /claude-home ARG_TEST')],
      [['user', '[Image #1] /claude-home ARG_TEST', 's1']]
    ],
    [
      'skill whose run ended without an answer',
      [
        started('s1', 'r1', SKILL_NORM),
        runLine('e1', 'r1', { kind: 'terminal', terminal: 'completed' }, 1000),
        display('d1', 'r1', '/late-ignored')
      ],
      [['user', SKILL_NORM, 's1']]
    ],
    [
      'ordinary start without an intent (no row, as on main)',
      [started('s1', 'r1', 'Summarize the session'), reply('a1', 'r1', 'Summary')],
      [['assistant', 'Summary', 'a1']]
    ]
  ])('%s', async (_name, lines, expected) => {
    expect(await importMuse(lines)).toEqual(expected)
    expect(await importMuse(lines, true)).toEqual(expected)
  })

  it('keeps frame identities unchanged when a frame holds a start and an answer', async () => {
    const frame = JSON.stringify({
      retained_frame: 'batch',
      children: [
        { child_index: 0, record_json: started('s1', 'r1', '/do it') },
        { child_index: 1, record_json: reply('a1', 'r1', 'Done') }
      ]
    })
    expect(await importMuse([frame])).toEqual([['assistant', 'Done', '#0']])
    expect(await importMuse([frame], true)).toEqual([['assistant', 'Done', 'a1']])
    expect(decodeMuseTranscriptLine(started('s1', 'r1', '/do it'), 'f')).toBeNull()
  })

  it('does not evict earlier replies that still fit alongside a waiting skill at EOF', async () => {
    const items = await importMuse([
      reply('a1', 'r1', 'hello', 0),
      reply('a2', 'r1', 'b'.repeat(16_752_640), 1000),
      started('s1', 'r2', `/skill ${'x'.repeat(14_993)}`)
    ])
    expect(items.map(([role, text, id]) => [role, text.length, id])).toEqual([
      ['assistant', 5, 'a1'],
      ['assistant', 16_752_640, 'a2'],
      ['user', 15_000, 's1']
    ])
  })
})
