import { expect, it } from 'vitest'
import { claudeGatewayModelUnavailableFrame as classify } from './claude-gateway-model-unavailable'

it('recognizes a gateway rejecting a saved bot model after a provider change', () => {
  const model = 'token-hub/deepseek-v4.1-flash-1214'
  const refusal = (text: string) =>
    classify({
      type: 'assistant',
      error: 'unknown',
      is_api_error_message: true,
      api_error_status: 400,
      message: { role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text }] }
    })
  const text = `API Error: 400 The supported API model names are deepseek-flash, deepseek-v4-pro, but you passed ${model}. (request_id: abc)`
  expect(refusal('API Error: 400 Model not exist.')).toBeTruthy()
  expect(refusal(`Invalid input: ${text}`)).toBeNull()
  expect(refusal(text)).toBeTruthy()
})
