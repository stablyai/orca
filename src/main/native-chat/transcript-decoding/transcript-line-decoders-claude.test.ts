import { describe, expect, it } from 'vitest'
import {
  decodeClaudeChatTranscriptLine,
  decodeClaudeTranscriptLine
} from './transcript-line-decoders-claude'
import { isNativeChatProviderTurnStart } from '#shared/native-chat/transcript/turns/native-chat-provider-turn-start'
import {
  claudeToolResults,
  readClaudeMessageEnvelope
} from '../../claude/structured/journal/claude-structured-item-translation'

it('preserves ToolSearch names in order in the transcript and live journal', () => {
  const content = [
    { type: 'tool_reference', tool_name: 'list_tasks' },
    { type: 'text', text: 'Next' },
    { type: 'tool_reference', tool_name: 'read_task' }
  ]
  const frame = {
    type: 'user',
    uuid: 'u',
    session_id: 's',
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content }] }
  }
  const output = 'list_tasks\nNext\nread_task'
  expect(decodeClaudeTranscriptLine(JSON.stringify(frame), 'u')?.blocks).toEqual([
    { type: 'tool-result', callId: 't', output }
  ])
  const envelope = readClaudeMessageEnvelope(frame)
  if (!envelope) {
    throw new Error('Expected Claude message')
  }
  expect(claudeToolResults(envelope)).toEqual([{ toolUseId: 't', output, failed: false }])
})

function compactBoundaryLine(isSidechain: boolean): string {
  return JSON.stringify({
    type: 'system',
    subtype: 'compact_boundary',
    uuid: 'b1',
    sessionId: 'session-1',
    timestamp: '2026-01-01T00:00:00.000Z',
    content: 'Conversation compacted',
    isSidechain,
    compactMetadata: { trigger: 'auto', preTokens: 120000 }
  })
}

describe.each([
  ['decodeClaudeTranscriptLine', decodeClaudeTranscriptLine],
  ['decodeClaudeChatTranscriptLine', decodeClaudeChatTranscriptLine]
])('%s compact boundaries', (_name, decode) => {
  it('decodes a main-chain boundary into one compaction status row', () => {
    const decoded = decode(compactBoundaryLine(false), 'fallback')
    expect(decoded).toMatchObject({ id: 'b1', role: 'system', source: 'transcript' })
    expect(decoded?.blocks).toEqual([
      {
        type: 'text',
        text: 'Context compacted',
        presentation: 'compaction',
        compaction: {
          evidence: { provider: 'Claude', measurement: 'boundary', trigger: 'auto' },
          tokensBefore: 120000
        }
      }
    ])
  })
})

describe('decodeClaudeTranscriptLine leading system reminders', () => {
  const reminder = '<system-reminder>\nLinked sessions now\n</system-reminder>\n\n'
  const decodedText = (content: unknown) =>
    decodeClaudeTranscriptLine(
      JSON.stringify({ type: 'user', uuid: 'u1', message: { role: 'user', content } }),
      'fallback'
    )?.blocks

  it('keeps the prompt typed after a reminder', () => {
    const typed = [{ type: 'text', text: '31-40' }]
    expect(decodedText(`${reminder}31-40`)).toEqual(typed)
    expect(
      decodedText([
        { type: 'text', text: reminder },
        { type: 'text', text: '31-40' }
      ])
    ).toEqual(typed)
  })

  it('leaves a reminder-only turn recognizable as noise', () => {
    expect(decodedText(reminder)).toEqual([{ type: 'text', text: reminder }])
  })
})

describe('Claude narration', () => {
  const NARRATION = 'CAQSFgoRCBIYAjgBQgluYXJyYXRpb24SAQA='
  const THINKING = 'CAQSFQoQCBIYAjgBQgh0aGlua2luZxIBAA=='
  const decoded = (...signatures: string[]) =>
    decodeClaudeTranscriptLine(
      JSON.stringify({
        type: 'assistant',
        uuid: 'row',
        message: {
          role: 'assistant',
          content: signatures.map((signature) => ({
            type: 'thinking',
            thinking: 'Text',
            signature
          }))
        }
      }),
      'fallback'
    )
  const plain = { type: 'text', text: 'Text' }

  it('marks a record signed as narration and leaves it a reasoning row', () => {
    expect(decoded(NARRATION)).toMatchObject({
      role: 'reasoning',
      blocks: [{ ...plain, presentation: 'narration' }]
    })
  })

  it.each([
    ['a private thought', [THINKING], [plain]],
    ['a signature that only contains the word', ['bmFycmF0aW9u'], [plain]],
    ['a truncated signature', [NARRATION.slice(0, 16)], [plain]],
    ['a record that mixes in a private thought', [NARRATION, THINKING], [plain, plain]]
  ])('never marks %s', (_name, signatures, blocks) => {
    expect(decoded(...signatures)).toMatchObject({ role: 'reasoning' })
    expect(decoded(...signatures)?.blocks).toEqual(blocks)
  })
})

describe('messages Claude was given by something other than a person', () => {
  const peerText =
    'Another Claude session sent a message: <cross-session-message>hello</cross-session-message>'
  const decodeRow = (content: unknown, extra: Record<string, unknown>) =>
    decodeClaudeChatTranscriptLine(
      JSON.stringify({
        type: 'user',
        uuid: 'row',
        timestamp: '2026-12-27T10:00:00.000Z',
        isSidechain: false,
        message: { role: 'user', content },
        ...extra
      }),
      'fallback'
    )

  it.each([
    ['a peer message', { isMeta: true, origin: { kind: 'peer' }, turnOrigin: 'peer' }],
    ['a notice with only turnOrigin', { isMeta: true, turnOrigin: 'system' }]
  ])('marks %s as a turn start without its text', (_name, extra) => {
    const row = decodeRow(peerText, extra)
    expect(row).toMatchObject({ id: 'row', role: 'system', timestamp: 1_798_365_600_000 })
    expect(row && isNativeChatProviderTurnStart(row)).toBe(true)
    expect(JSON.stringify(row)).not.toContain('cross-session-message')
  })

  it.each([
    ["a person's identical paste", { origin: { kind: 'human' }, turnOrigin: 'human' }],
    ['an old row without an origin', {}],
    ['a voice call', { origin: { kind: 'voice-call' }, turnOrigin: 'host_synthetic' }]
  ])('keeps %s as a prompt', (_name, extra) => {
    expect(decodeRow(peerText, extra)).toMatchObject({
      id: 'row',
      role: 'user',
      blocks: [{ type: 'text', text: peerText }]
    })
  })

  it('keeps the tool result a delivery carries', () => {
    const content = [
      { type: 'text', text: peerText },
      { type: 'tool_result', tool_use_id: 'toolu_1', content: 'ok' }
    ]
    expect(decodeRow(content, { isMeta: true, origin: { kind: 'peer' } })).toMatchObject({
      role: 'tool',
      blocks: [{ type: 'tool-result', callId: 'toolu_1', output: 'ok' }]
    })
  })

  it('keeps an image companion whose second source is blank', () => {
    const content = [
      { type: 'text', text: '[Image: source: /a.png]' },
      { type: 'text', text: '[Image: source: ]' }
    ]
    expect(decodeRow(content, { isMeta: true, turnOrigin: 'system' })).toMatchObject({
      role: 'user',
      blocks: content
    })
  })

  it('keeps Stop-hook feedback on its turn', () => {
    expect(
      decodeRow('Stop hook feedback:\nFix tests', { isMeta: true, turnOrigin: 'system' })
    ).toMatchObject({ role: 'system', blocks: [{ presentation: 'hook-sent-back' }] })
  })
})
