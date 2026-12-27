import { describe, expect, it } from 'vitest'
import { ClaudeKeptAgentResponder } from './claude-kept-agent-responder'
import { CLAUDE_AGENT_ENDED_ABORT } from '../claude-agent-ended-abort'

const settle = () => new Promise((resolve) => setImmediate(resolve))

describe('ClaudeKeptAgentResponder', () => {
  it('answers an approval in the SDK wire shape, and a cancelled one not at all', async () => {
    const lines: string[] = []
    const answers: ((allow: boolean) => void)[] = []
    const responder = new ClaudeKeptAgentResponder(
      {
        canUseTool: (_tool, input) =>
          new Promise((resolve) =>
            answers.push((allow) =>
              resolve(
                allow
                  ? { behavior: 'allow', updatedInput: input }
                  : { behavior: 'deny', message: 'no' }
              )
            )
          )
      },
      undefined,
      (line) => lines.push(line)
    )
    const ask = (id: string) => ({
      type: 'control_request',
      request_id: id,
      request: {
        subtype: 'can_use_tool',
        tool_name: 'Bash',
        input: { command: 'ls' },
        tool_use_id: `tu-${id}`
      }
    })
    expect(responder.observe(ask('r1'))).toBe(true)
    // A held request re-sent on reattach is the same request, asked once.
    expect(responder.observe(ask('r1'))).toBe(true)
    responder.observe(ask('r2'))
    responder.observe({ type: 'control_cancel_request', request_id: 'r2' })
    expect(answers).toHaveLength(2)
    answers[1](true)
    answers[0](true)
    await settle()
    expect(lines.map((line) => JSON.parse(line))).toEqual([
      {
        type: 'control_response',
        response: {
          subtype: 'success',
          request_id: 'r1',
          response: { behavior: 'allow', updatedInput: { command: 'ls' }, toolUseID: 'tu-r1' }
        }
      }
    ])
    expect(responder.observe({ type: 'assistant' })).toBe(false)
  })

  it('tells a request the agent ended apart from one Claude withdrew', () => {
    const signals: AbortSignal[] = []
    const responder = new ClaudeKeptAgentResponder(
      {
        canUseTool: (_tool, _input, { signal }) => {
          signals.push(signal)
          return new Promise(() => {})
        }
      },
      undefined,
      () => {}
    )
    const ask = (id: string) => ({
      type: 'control_request',
      request_id: id,
      request: { subtype: 'can_use_tool', tool_name: 'Bash', input: {}, tool_use_id: `tu-${id}` }
    })
    responder.observe(ask('withdrawn'))
    responder.observe(ask('ended'))
    responder.observe({ type: 'control_cancel_request', request_id: 'withdrawn' })
    responder.dispose()
    expect(signals.map((signal) => signal.reason === CLAUDE_AGENT_ENDED_ABORT)).toEqual([
      false,
      true
    ])
  })
})
