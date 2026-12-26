import { expect, it } from 'vitest'
import { AGY_CONVERSATION_BACKEND, readAgyConversationBackend } from './agy-conversation-backend'

it('records only the auth route and reported model', () => {
  const launch = {
    antigravityChatAuth: {
      method: 'agent-platform' as const,
      gcpProject: 'private-project-id',
      gcpLocation: 'private-location'
    },
    env: { GEMINI_API_KEY: 'private-api-key', AGY_TOKEN: 'private-token' },
    account: { email: 'private@example.test', id: 'private-account-id' }
  }
  const cursor = AGY_CONVERSATION_BACKEND.record(launch, {
    models: { currentModelId: 'gemini-4-carbon', availableModels: [] }
  })
  expect(cursor).toBe('{"v":1,"auth":"agent-platform","model":"gemini-4-carbon","mcp":[]}')
  expect(readAgyConversationBackend(cursor)).toEqual({
    v: 1,
    auth: 'agent-platform',
    model: 'gemini-4-carbon',
    mcp: []
  })
  expect(AGY_CONVERSATION_BACKEND.recordedModel?.(cursor)).toBe('gemini-4-carbon')
  expect(readAgyConversationBackend('{"v":1,"auth":"agy-login"}')).toEqual({
    v: 1,
    auth: 'agy-login'
  })
  expect(AGY_CONVERSATION_BACKEND.recordedModel?.('{"v":1,"auth":"agy-login"}')).toBeUndefined()
})

it.each([
  '{',
  '{"v":2,"auth":"agy-login"}',
  '{"v":1,"auth":"unknown-route"}',
  '{"v":1,"auth":"agy-login","model":false}',
  '{"v":1,"auth":"agy-login","email":"private@example.test"}',
  `${' '.repeat(4096)}{"v":1,"auth":"agy-login"}`
])('treats malformed, foreign or oversized cursors as unrecorded', (cursor) => {
  expect(readAgyConversationBackend(cursor)).toBeUndefined()
})
