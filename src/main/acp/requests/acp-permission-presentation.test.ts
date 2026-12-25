import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { AcpTimelineTranslator } from '../timeline/acp-timeline-translator'
import type { AcpDialect } from '../acp-dialects/acp-dialect'
import { CODEBUDDY_ACP_DIALECT } from '../acp-dialects/codebuddy-dialect'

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

function lane(dialect?: AcpDialect) {
  const translator = new AcpTimelineTranslator({ sessionId: 's', dialect })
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

  it('keeps the title an OpenCode request sends and adds no tool name or arguments', () => {
    const { call, permission } = lane()
    const frames = opencodeFrames()
    call(frames.call)
    const body = permission(frames.toolCall)
    expect(body).toMatchObject({ title: frames.toolCall.title, detail: null })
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

// CodeBuddy 2.183-2.191 names the tool only in `_meta` and always sends `rawInput`, never a title.
describe('a CodeBuddy permission card', () => {
  it('names the tool and shows what it will run, announced or not', () => {
    const input = { command: 'rm -rf build', description: 'Clean' }
    const request = {
      toolCallId: 'call-1',
      rawInput: input,
      _meta: { 'codebuddy.ai/toolName': 'Bash' }
    }
    const card = {
      title: 'Allow Bash?',
      toolName: 'Bash',
      detail: '{\n  "command": "rm -rf build",\n  "description": "Clean"\n}'
    }
    const { call, permission } = lane(CODEBUDDY_ACP_DIALECT)
    expect(permission(request)).toMatchObject(card)
    call({
      sessionUpdate: 'tool_call',
      toolCallId: 'call-1',
      title: '`rm -rf build`',
      rawInput: input,
      _meta: { 'codebuddy.ai/toolName': 'Bash' }
    })
    expect(permission(request)).toMatchObject(card)
  })

  it('shows the plan an ExitPlanMode request asks to implement', () => {
    const { permission } = lane(CODEBUDDY_ACP_DIALECT)
    const body = permission({
      toolCallId: 'call-1',
      rawInput: {},
      _meta: {
        'codebuddy.ai/toolName': 'ExitPlanMode',
        'codebuddy.ai/planFilePath': '/home/u/.codebuddy/plans/a.md',
        'codebuddy.ai/plan': '# Plan\n\n1. Edit a.ts\n'
      }
    })
    expect(body).toMatchObject({
      title: 'Review proposed plan',
      subject: {
        kind: 'plan',
        text: '# Plan\n\n1. Edit a.ts',
        filePath: '/home/u/.codebuddy/plans/a.md'
      },
      detail: '# Plan\n\n1. Edit a.ts'
    })
    expect(body).not.toHaveProperty('toolName')
  })
})
