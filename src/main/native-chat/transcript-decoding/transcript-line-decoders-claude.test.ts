import { describe, expect, it } from 'vitest'
import { isToolResultBlock } from '../../../shared/native-chat/native-chat-types'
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

  it('drops a sidechain boundary', () => {
    expect(decode(compactBoundaryLine(true), 'fallback')).toBeNull()
  })
})

function editCard(hunkRows: string[][]) {
  const structuredPatch = hunkRows.map((lines, index) => ({
    oldStart: index * 100 + 1,
    newStart: index * 100 + 1,
    lines
  }))
  const line = JSON.stringify({
    type: 'user',
    uuid: 'u1',
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] },
    toolUseResult: { filePath: '/repo/a.ts', structuredPatch }
  })
  const result = decodeClaudeTranscriptLine(line, 'fallback')?.blocks.find(isToolResultBlock)
  return editFilesFromToolPair({ name: 'Edit', input: {}, result })?.[0]
}

function rewriteRows(count: number): string[] {
  return [
    ...Array.from({ length: count }, (_, index) => `-old ${index}`),
    '\\ No newline at end of file',
    ...Array.from({ length: count }, (_, index) => `+new ${index}`)
  ]
}

it('counts every changed row of a large edit, and marks a card it cuts', () => {
  expect(editCard([rewriteRows(250)])).toMatchObject({ added: 250, removed: 250, truncated: false })
  expect(editCard(Array.from({ length: 41 }, () => ['-a', '+b']))).toMatchObject({
    added: 41,
    removed: 41,
    truncated: false
  })
  expect(editCard([rewriteRows(1_200)])).toMatchObject({
    added: 1_200,
    removed: 1_200,
    truncated: true
  })
})

// Recorded from Claude Code 2.1.355, which writes a patch's leading tabs as spaces.
it("shows an edit with the file's own tabs", () => {
  const line = JSON.stringify({
    type: 'user',
    uuid: 'u1',
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] },
    toolUseResult: {
      filePath: '/repo/main.go',
      oldString: '\tif true {\n\t\tprintln("b")\n\t}',
      newString: '\tprintln("b")',
      originalFile: 'func main() {\n  // two spaces\n\tif true {\n\t\tprintln("b")\n\t}\n}\n',
      replaceAll: false,
      structuredPatch: [
        {
          oldStart: 1,
          oldLines: 6,
          newStart: 1,
          newLines: 4,
          lines: [
            ' func main() {',
            '   // two spaces',
            '-  if true {',
            '-    println("b")',
            '-  }',
            '+  println("b")',
            ' }'
          ]
        }
      ]
    }
  })
  const result = decodeClaudeTranscriptLine(line, 'fallback')?.blocks.find(isToolResultBlock)
  expect(result?.editPatch?.hunks[0]?.lines).toEqual([
    ' func main() {',
    '   // two spaces',
    '-\tif true {',
    '-\t\tprintln("b")',
    '-\t}',
    '+\tprintln("b")',
    ' }'
  ])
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
