import { describe, expect, it } from 'vitest'
import {
  decodeClaudeChatTranscriptLine,
  decodeClaudeTranscriptLine
} from './transcript-line-decoders-claude'
import { isNativeChatProviderTurnStart } from '../../../shared/native-chat/transcript/turns/native-chat-provider-turn-start'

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
        compaction: { tokensBefore: 120000 }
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

describe('Claude provider-delivered turn starts', () => {
  const peerText =
    'Another Claude session sent a message: <cross-session-message>hello</cross-session-message>'
  const ts = '2026-12-27T10:00:00.000Z'
  const tsMs = Date.parse(ts)
  const userLine = (uuid: string, content: unknown, extra: Record<string, unknown> = {}) =>
    JSON.stringify({
      type: 'user',
      uuid,
      timestamp: ts,
      isSidechain: false,
      message: { role: 'user', content },
      ...extra
    })

  it('marks root peer, turnOrigin-only system, and task deliveries only in chat decoding', () => {
    const peerMeta = userLine('peer-1', peerText, {
      isMeta: true,
      origin: { kind: 'peer' },
      turnOrigin: 'peer'
    })
    const systemMeta = userLine('sys-1', '[Cross-session delivery notice] delivered', {
      isMeta: true,
      turnOrigin: 'system'
    })
    const systemUnflagged = userLine('sys-2', 'Scheduled wake', { turnOrigin: 'system' })
    const taskWake = userLine('task-1', '<task-notification>done</task-notification>', {
      origin: { kind: 'task-notification' },
      turnOrigin: 'task_notification'
    })

    for (const [id, line] of [
      ['peer-1', peerMeta],
      ['sys-1', systemMeta],
      ['sys-2', systemUnflagged],
      ['task-1', taskWake]
    ] as const) {
      const chatRow = decodeClaudeChatTranscriptLine(line, 'fallback')
      expect(chatRow).toMatchObject({ id, role: 'system', timestamp: tsMs, source: 'transcript' })
      expect(chatRow !== null && isNativeChatProviderTurnStart(chatRow)).toBe(true)
      expect(decodeClaudeTranscriptLine(line, 'fallback')).toBeNull()
    }
  })

  it('keeps human paste, legacy rows, mixed tool results, feedback, children, and compact summaries off the marker', () => {
    const humanPaste = decodeClaudeChatTranscriptLine(
      userLine('human-1', peerText, { origin: { kind: 'human' }, turnOrigin: 'human' }),
      'fallback'
    )
    expect(humanPaste).toMatchObject({ id: 'human-1', role: 'user' })
    expect(humanPaste !== null && isNativeChatProviderTurnStart(humanPaste)).toBe(false)

    const legacy = decodeClaudeChatTranscriptLine(userLine('legacy-1', peerText), 'fallback')
    expect(legacy).toMatchObject({ id: 'legacy-1', role: 'user' })
    expect(legacy !== null && isNativeChatProviderTurnStart(legacy)).toBe(false)

    const mixedDelivery = decodeClaudeChatTranscriptLine(
      userLine(
        'mixed-1',
        [
          { type: 'text', text: peerText },
          { type: 'tool_result', tool_use_id: 'toolu_1', content: 'ok' }
        ],
        { turnOrigin: 'system' }
      ),
      'fallback'
    )
    expect(mixedDelivery).toMatchObject({
      id: 'mixed-1',
      role: 'tool',
      blocks: [{ type: 'tool-result', callId: 'toolu_1', output: 'ok' }]
    })

    const feedback = decodeClaudeChatTranscriptLine(
      userLine('fb-1', 'Stop hook feedback:\nFix tests', { turnOrigin: 'system' }),
      'fallback'
    )
    expect(feedback).toMatchObject({ id: 'fb-1', role: 'system' })
    expect(feedback !== null && isNativeChatProviderTurnStart(feedback)).toBe(false)
    expect(feedback?.blocks[0]).toMatchObject({
      type: 'text',
      presentation: 'hook-sent-back',
      tone: 'warning'
    })

    expect(
      decodeClaudeChatTranscriptLine(
        userLine('child-1', peerText, { origin: { kind: 'peer' }, parent_tool_use_id: 'toolu_p' }),
        'fallback'
      )
    ).toBeNull()
    expect(
      decodeClaudeChatTranscriptLine(
        userLine('side-1', peerText, { origin: { kind: 'peer' }, isSidechain: true }),
        'fallback'
      )
    ).toBeNull()
    expect(
      decodeClaudeChatTranscriptLine(
        userLine('compact-1', 'Summary', { origin: { kind: 'peer' }, isCompactSummary: true }),
        'fallback'
      )
    ).toBeNull()
  })
})
