import { describe, expect, it } from 'vitest'
import type { NativeChatBlock } from '../../../../../../shared/native-chat/native-chat-types'
import { buildNativeChatToolRunRows } from './native-chat-tool-run-rows'

const bashEditResult = {
  type: 'tool-result',
  callId: 't1',
  output: 'ok',
  editPatch: {
    hunks: [],
    files: [
      {
        filePath: '/repo/a.ts',
        hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-a', '+b'] }]
      }
    ]
  }
} as NativeChatBlock

describe('buildNativeChatToolRunRows', () => {
  it('keeps a Bash command line row alongside its diff cards', () => {
    const blocks = [
      { type: 'tool-call', name: 'Bash', callId: 't1', input: { command: 'sed -i ...' } },
      bashEditResult
    ] as NativeChatBlock[]
    const rows = buildNativeChatToolRunRows({ blocks, headerBlocks: blocks })
    expect(rows.map((row) => row.kind)).toEqual(['line', 'edit'])
    expect(rows[0]).toMatchObject({ kind: 'line', result: bashEditResult })
  })

  it('does not turn an unrelated MCP tool into a diff card', () => {
    const blocks = [
      {
        type: 'tool-call',
        name: 'mcp__review__preview_changes',
        callId: 'c1',
        input: { changes: [{ path: 'a.ts', kind: 'add', diff: 'example' }] }
      },
      { type: 'tool-result', callId: 'c1', output: 'No files changed' }
    ] as NativeChatBlock[]
    const rows = buildNativeChatToolRunRows({ blocks, headerBlocks: blocks })
    expect(rows.map((row) => row.kind)).toEqual(['line'])
  })
})
