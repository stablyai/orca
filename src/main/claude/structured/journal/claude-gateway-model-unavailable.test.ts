import { expect, it } from 'vitest'
import { ClaudeAssistantFailures } from './claude-assistant-failures'

it('recognizes a gateway rejecting a saved bot model after a provider change', () => {
  const model = 'token-hub/deepseek-v4.1-flash-1214'
  const failures = new ClaudeAssistantFailures(
    undefined,
    () => model,
    () => true
  )
  const refusal = (text: string, status = 400) =>
    failures.notice({
      type: 'assistant',
      error: 'unknown',
      is_api_error_message: true,
      api_error_status: status,
      message: { role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text }] }
    })
  const text = `API Error: 400 The supported API model names are deepseek-flash, deepseek-v4-pro, but you passed ${model}. (request_id: abc)`
  expect(refusal('API Error: 400 Model not exist.')?.failure?.kind).toBe('modelUnavailable')
  expect(refusal(`Invalid input: ${text}`)?.failure?.kind).not.toBe('modelUnavailable')
  expect(refusal(text, 401)?.failure?.kind).not.toBe('modelUnavailable')
  expect(refusal(text)).toMatchObject({
    kind: 'status',
    tone: 'error',
    text: expect.stringContaining('Pick another model'),
    failure: { kind: 'modelUnavailable', modelConfirmedGone: true }
  })
})
