import { describe, expect, it } from 'vitest'
import {
  isToolResultBlock,
  type NativeChatBlock
} from '../../../shared/native-chat/native-chat-types'
import {
  buildEditCards,
  buildEditSummaries
} from '../../../shared/native-chat/tools/native-chat-edit-cards'
import { editFilesFromToolPair } from '../../../shared/native-chat/tools/native-chat-edit-normalize'
import {
  decodeClaudeChatTranscriptLine,
  decodeClaudeTranscriptLine
} from './transcript-line-decoders-claude'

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

it('turns a Bash bashEditDiff into one multi-file edit patch and cards', () => {
  const line = JSON.stringify({
    type: 'user',
    uuid: 'u1',
    message: {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }]
    },
    toolUseResult: {
      bashEditDiff: {
        files: [
          {
            filePath: '/repo/a.ts',
            hunks: [
              {
                oldStart: 1,
                oldLines: 1,
                newStart: 1,
                newLines: 2,
                lines: ['-old', '+new', '+more']
              }
            ]
          },
          {
            filePath: '/repo/b.py',
            hunks: [
              {
                oldStart: 5,
                oldLines: 0,
                newStart: 5,
                newLines: 1,
                lines: ['+added']
              }
            ]
          }
        ],
        moreFiles: 1
      }
    }
  })
  const decoded = decodeClaudeTranscriptLine(line, 'fallback')
  const result = decoded?.blocks.find(isToolResultBlock)
  expect(result?.editPatch?.files).toHaveLength(2)
  expect(result?.editPatch?.moreFiles).toBe(1)

  const files = editFilesFromToolPair({
    name: 'Bash',
    input: { command: 'sed -i ...' },
    result
  })
  expect(files?.map((file) => file.path)).toEqual(['/repo/a.ts', '/repo/b.py'])
  expect(files?.[0]).toMatchObject({ added: 2, removed: 1, lineNumbersKnown: true })
  expect(files?.[1]).toMatchObject({ added: 1, removed: 0, lineNumbersKnown: true })

  const blocks = [
    { type: 'tool-call', name: 'Bash', callId: 't1', input: { command: 'sed -i ...' } },
    result!
  ] as NativeChatBlock[]
  const cards = buildEditCards(blocks)
  expect([...cards.editCards.values()][0]?.files).toHaveLength(2)
  expect(cards.consumedResults.has(result!)).toBe(true)
  const summaries = buildEditSummaries(blocks)
  expect([...summaries.values()][0]?.files).toHaveLength(2)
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
