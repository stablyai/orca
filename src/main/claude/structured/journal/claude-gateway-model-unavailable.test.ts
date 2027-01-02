import { expect, it } from 'vitest'
import type { AgentJournalItemBody } from '#shared/agent-session/journal/agent-session-journal-types'
import {
  buildChatWorkerRequestError,
  chatRequestError,
  modelUnavailableCliWarningLines
} from '../../../runtime/orchestration/workers/turn-stops/chat-worker-error-words'
import { ClaudeAssistantFailures } from './claude-assistant-failures'

const model = 'token-hub/deepseek-v4.1-flash-1214'
const text = `API Error: 400 The supported API model names are deepseek-flash, deepseek-v4-pro, but you passed ${model}. (request_id: abc)`

const refusalFrame = (text: string, status = 400) => ({
  type: 'assistant',
  error: 'unknown',
  is_api_error_message: true,
  api_error_status: status,
  message: { role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text }] }
})

it('recognizes a gateway rejecting a saved bot model after a provider change', () => {
  const failures = new ClaudeAssistantFailures(
    undefined,
    () => model,
    () => true
  )
  const refusal = (text: string, status?: number) => failures.notice(refusalFrame(text, status))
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

it("keeps the gateway's accepted models in the worker error, without CLI update advice", () => {
  const workerError = (frame: Record<string, unknown>) => {
    const row = new ClaudeAssistantFailures().notice(frame)
    const bodies: AgentJournalItemBody[] = [
      { kind: 'turn', turnId: 'turn', state: 'completed', outcome: 'failure' },
      ...(row ? [row] : [])
    ]
    const items = bodies.map((body, sequence) => ({
      itemId: `item-${sequence}`,
      revision: 1,
      sequence,
      observedAt: 0,
      body
    }))
    const error = chatRequestError({ items, submissions: [] }, { kind: 'turn', id: 'item-0' })
    return (
      error &&
      buildChatWorkerRequestError(
        { sessionId: 'session', agent: 'claude', outcome: 'failure', id: 'item-0' },
        error,
        null
      )
    )
  }
  const refused = workerError(refusalFrame(text))
  expect(refused).toMatchObject({ text: expect.stringContaining(model), detail: text })
  expect(refused && modelUnavailableCliWarningLines(refused)).toEqual([])

  const notFound = workerError({ type: 'assistant', error: 'model_not_found' })
  expect(notFound && modelUnavailableCliWarningLines(notFound)).toHaveLength(1)
})
