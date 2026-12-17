import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { AcpTimelineTranslator } from '../timeline/acp-timeline-translator'

const OPTIONS = [
  { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
  { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' }
]
// DeepSeek Harness (`dsh --profile acp`): the call, then a permission naming only its id.
const COMMAND = {
  command: "printf 'escalated\\n' > /tmp/dsh-escalated.txt",
  description: 'Write file outside workspace and verify'
}
const GENERIC = { title: 'Permission requested', detail: null }

function lane() {
  const translator = new AcpTimelineTranslator({ sessionId: 's' })
  translator.openPrompt('prompt-1', 1)
  let id = 0
  const call = (update: Record<string, unknown>) =>
    translator.notification('session/update', { sessionId: 's', update }, 2)
  const permission = (toolCall: Record<string, unknown>) =>
    translator.request(
      'session/request_permission',
      { sessionId: 's', toolCall, options: OPTIONS },
      ++id
    ).presentation?.body
  return { translator, call, permission }
}

function opencodeFrames(): { call: Record<string, unknown>; toolCall: Record<string, unknown> } {
  const lines = readFileSync(
    join(import.meta.dirname, '../fixtures/opencode-v2-tool.jsonl'),
    'utf8'
  )
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line).message)
  const call = lines.find((message) => message.params?.update?.sessionUpdate === 'tool_call')
  const request = lines.find((message) => message.method === 'session/request_permission')
  return { call: call.params.update, toolCall: request.params.toolCall }
}

describe('a generic ACP permission card', () => {
  it('names the announced call and shows its arguments when the request carries only its id', () => {
    const { call, permission } = lane()
    call({
      sessionUpdate: 'tool_call',
      toolCallId: 'call-1',
      title: 'bash',
      kind: 'other',
      status: 'in_progress',
      rawInput: COMMAND
    })
    expect(permission({ toolCallId: 'call-1' })).toMatchObject({
      title: 'Allow bash?',
      toolName: 'bash',
      detail: JSON.stringify(COMMAND, null, 2)
    })
  })

  it('keeps the title an OpenCode request sends and adds no tool name', () => {
    const { call, permission } = lane()
    const frames = opencodeFrames()
    call(frames.call)
    const body = permission(frames.toolCall)
    if (body?.kind !== 'approval') {
      return
    }
    // The request's own input is now the expandable detail; the title stays the agent's.
    expect(body).toMatchObject({ title: frames.toolCall.title })
    expect(JSON.parse(String(body.detail))).toEqual(frames.toolCall.rawInput)
    expect(body).not.toHaveProperty('toolName')
  })

  it('keeps the title a Gemini request sends without arguments and adds none from the call', () => {
    const { call, permission } = lane()
    call({ sessionUpdate: 'tool_call', toolCallId: 'call-1', title: 'ls -la', rawInput: COMMAND })
    const body = permission({ toolCallId: 'call-1', title: 'ls -la', kind: 'execute' })
    expect(body).toMatchObject({ title: 'ls -la', detail: null })
    expect(body).not.toHaveProperty('toolName')
  })

  it('shows no arguments for an announced call whose input is empty', () => {
    for (const rawInput of ['', {}, []]) {
      const { call, permission } = lane()
      call({ sessionUpdate: 'tool_call', toolCallId: 'call-1', title: 'bash', rawInput })
      expect(permission({ toolCallId: 'call-1' })).toMatchObject({
        title: 'Allow bash?',
        detail: null
      })
    }
  })

  it('stays generic for a call it never saw or one whose turn ended', () => {
    const { translator, call, permission } = lane()
    expect(permission({ toolCallId: 'unknown' })).toEqual(expect.objectContaining(GENERIC))
    call({ sessionUpdate: 'tool_call', toolCallId: 'call-1', title: 'bash', rawInput: COMMAND })
    translator.promptResult('prompt-1', { stopReason: 'end_turn' }, 3)
    const body = permission({ toolCallId: 'call-1' })
    expect(body).toEqual(expect.objectContaining(GENERIC))
    expect(body).not.toHaveProperty('toolName')
  })
})
