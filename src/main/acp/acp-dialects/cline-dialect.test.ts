import { describe, expect, it } from 'vitest'
import type { ToolCallUpdate } from '../generated/acp-protocol.generated'
import { CLINE_ACP_DIALECT } from './cline-dialect'

describe('Cline normalizeToolUpdate', () => {
  it('parses replayed JSONL rawOutput with trailing newlines or CRLF', () => {
    const rawOutput = [
      JSON.stringify({ result: '[Command exited with code 0]\nok', success: true }),
      JSON.stringify({ result: '[Command exited with code 2]\nboom', success: false }),
      ''
    ].join('\r\n')

    expect(
      CLINE_ACP_DIALECT.normalizeToolUpdate?.({
        toolCallId: 'call-1',
        status: 'completed',
        rawOutput
      })
    ).toEqual({
      toolCallId: 'call-1',
      status: 'failed',
      rawOutput: { stdout: 'ok\nboom', exitCode: 2 }
    })
  })

  it('leaves blank or malformed string rawOutput untouched', () => {
    for (const rawOutput of ['', '\n', '{"result":"ok"}\nnot-json']) {
      const update: ToolCallUpdate = { toolCallId: 'call-2', status: 'completed', rawOutput }
      expect(CLINE_ACP_DIALECT.normalizeToolUpdate?.(update)).toEqual(update)
    }
  })
})
