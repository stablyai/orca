import { describe, expect, it } from 'vitest'
import { QODER_ACP_DIALECT } from './qoder-dialect'
import type { ToolCallUpdate } from '../generated/acp-protocol.generated'

describe('QODER_ACP_DIALECT', () => {
  it('reads toolName from _meta.qoder', () => {
    const update: ToolCallUpdate = {
      toolCallId: 'call_1',
      title: 'echo ok',
      _meta: { qoder: { toolName: 'Bash' } }
    }
    expect(QODER_ACP_DIALECT.toolName?.(update)).toBe('Bash')
  })

  it('strips JSON rawInput text content on pending calls while keeping diff and terminal blocks', () => {
    const readPending: ToolCallUpdate = {
      toolCallId: 'call_read',
      status: 'pending',
      content: [{ type: 'content', content: { type: 'text', text: '{"file_path":"a.txt"}' } }]
    }
    expect(QODER_ACP_DIALECT.normalizeToolUpdate?.(readPending).content).toEqual([])

    const editPending: ToolCallUpdate = {
      toolCallId: 'call_edit',
      status: 'pending',
      content: [
        { type: 'diff', path: 'a.txt', oldText: 'old', newText: 'new' },
        { type: 'content', content: { type: 'text', text: '{"file_path":"a.txt"}' } }
      ]
    }
    expect(QODER_ACP_DIALECT.normalizeToolUpdate?.(editPending).content).toEqual([
      { type: 'diff', path: 'a.txt', oldText: 'old', newText: 'new' }
    ])
  })

  it('normalizes live Bash completion exit code from _meta.terminal_exit', () => {
    const update: ToolCallUpdate = {
      toolCallId: 'call_bash_ok',
      status: 'completed',
      rawOutput: 'ok_123',
      content: [{ type: 'terminal', terminalId: 'call_bash_ok' }],
      _meta: { terminal_exit: { terminal_id: 'call_bash_ok', exit_code: 0, signal: null } }
    }
    expect(QODER_ACP_DIALECT.normalizeToolUpdate?.(update)).toMatchObject({
      status: 'completed',
      rawOutput: { stdout: 'ok_123', exitCode: 0 }
    })
  })

  it('normalizes live failed Bash output and strips redundant fenced text', () => {
    const update: ToolCallUpdate = {
      toolCallId: 'call_bash_fail',
      status: 'failed',
      rawOutput: 'Exit code 1\nhello',
      content: [
        { type: 'content', content: { type: 'text', text: '```\nExit code 1\nhello\n```' } }
      ]
    }
    expect(QODER_ACP_DIALECT.normalizeToolUpdate?.(update)).toMatchObject({
      status: 'failed',
      rawOutput: { stdout: 'hello', exitCode: 1 },
      content: []
    })
  })

  it('normalizes replayed Bash output from session/load and strips fenced JSON console block', () => {
    const update: ToolCallUpdate = {
      toolCallId: 'call_bash_replay',
      status: 'completed',
      rawOutput: {
        kind: 'completed',
        stdout: 'done',
        stderr: 'warn',
        exitCode: 2
      },
      content: [
        {
          type: 'content',
          content: { type: 'text', text: '```console\n{"kind":"completed"}\n```' }
        }
      ]
    }
    expect(QODER_ACP_DIALECT.normalizeToolUpdate?.(update)).toMatchObject({
      status: 'failed',
      rawOutput: { stdout: 'done', stderr: 'warn', exitCode: 2 },
      content: []
    })
  })

  it('unwraps redundant fenced text content when rawOutput already carries the exact text', () => {
    const update: ToolCallUpdate = {
      toolCallId: 'call_read_done',
      status: 'completed',
      rawOutput: '1\thello world',
      content: [{ type: 'content', content: { type: 'text', text: '```\n1\thello world\n```' } }]
    }
    expect(QODER_ACP_DIALECT.normalizeToolUpdate?.(update)).toMatchObject({
      rawOutput: '1\thello world',
      content: []
    })
  })
})
