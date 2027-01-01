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

it('recognizes a provider refusing the model a chat switches back to', () => {
  const refused = (error: string) => new ClaudeAssistantFailures().refusedModel(error, model)
  const words = text.replace('API Error: 400 ', '')
  const gone = { kind: 'modelUnavailable', modelConfirmedGone: true, detail: { text: model } }
  for (const error of [
    `API error: 400 ${words} · model not changed`,
    `API error: 400 The supported API model names are a-one, but you passed ${model} · model not changed`,
    'API error: 400 Model not exist · model not changed',
    `Model '${model}' not found`
  ]) {
    expect(refused(error), error).toMatchObject(gone)
  }
  for (const error of [
    'API error: 400 The supported API model names are a-one, but you passed claude-opus-5-5 · model not changed',
    "Model 'claude-opus-5-5' not found",
    "Model 'claude-opus-5-5' not found. Try 'claude-opus-4-5' instead"
  ]) {
    const named = new ClaudeAssistantFailures().refusedModel(error, 'opus')
    expect(named?.detail?.text, error).toBe('Opus 5.5')
  }
  const dated = 'claude-opus-4-6@20260101'
  expect(
    new ClaudeAssistantFailures().refusedModel(
      `API error: 400 The supported API model names are claude-sonnet-4-6@20260101, but you passed ${dated} · model not changed`,
      'opus'
    )?.detail?.text
  ).toContain('20260101')
  const reply = new ClaudeAssistantFailures(undefined, () => 'opus').notice(
    refusalFrame(text.replace(model, 'claude-opus-5-5'))
  )
  expect(reply?.text).toContain('Opus 5.5')
  for (const error of [
    'API error: 400 max_tokens is too large · model not changed',
    'API error: 400 {"metadata":{"message":"Model not exist."},"detail":"Invalid API key"} · model not changed',
    `API error: 403 ${words} · model not changed`,
    'API error: 500 Model not exist · model not changed',
    'Network error. Please check your internet connection · model not changed'
  ]) {
    expect(refused(error), error).toBeUndefined()
  }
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
