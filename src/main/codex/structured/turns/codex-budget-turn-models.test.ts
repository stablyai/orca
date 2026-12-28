import { expect, it } from 'vitest'
import { startCodexTurn } from './codex-structured-turn-start'
import { createCodexDispatchEchoes } from './codex-structured-dispatch-echo'
import { createCodexTurnOpenWaits } from './codex-structured-turn-open-wait'
import { readRecord } from '../../app-server/codex-item-field-readers'
import type { CodexTurnHost, CodexTurnInput } from './codex-structured-turn-contract'

it('keeps interrupted turn pricing immutable while a different-model start is pending or fails', async () => {
  const pending = Promise.withResolvers<unknown>()
  const written = Promise.withResolvers<void>()
  const host: CodexTurnHost = {
    threadId: 'thread',
    options: new Map(),
    activeTurnIds: new Set(),
    abortedTurnIds: new Set(),
    dispatchEchoes: createCodexDispatchEchoes(),
    turnOpenWaits: createCodexTurnOpenWaits(),
    connection: {
      request: async (_method, params, options) => {
        const id = readRecord(params).clientUserMessageId
        if (id === 'timeout') {
          throw new Error('reply timed out')
        }
        if (id === 'failed') {
          written.resolve()
          const reply = await pending.promise
          options?.onReply?.(reply)
          return reply
        }
        const reply = { turn: { id: id === 'first' ? 'interrupted' : 'new-turn' } }
        options?.onReply?.(reply)
        return reply
      }
    }
  }
  const body: CodexTurnInput['body'] = {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: 'go' }]
  }
  await startCodexTurn(host, { clientMessageId: 'first', body, turnOptions: { model: 'gpt-5.2' } })
  expect(host.budgetTurnModels?.model('thread', 'interrupted')).toBe('gpt-5.2')
  host.activeTurnIds = new Set(['interrupted'])
  host.abortedTurnIds = new Set(['interrupted'])
  const next = startCodexTurn(host, {
    clientMessageId: 'failed',
    body,
    turnOptions: { model: 'gpt-5.4' }
  })
  const rejected = expect(next).rejects.toThrow('declined')
  await written.promise
  expect(host.budgetTurnModels?.model('thread', 'interrupted')).toBe('gpt-5.2')
  expect(host.budgetTurnModels?.model('thread', 'new-turn')).toBeUndefined()
  pending.reject(new Error('declined'))
  await rejected
  expect(host.budgetTurnModels?.model('thread', 'interrupted')).toBe('gpt-5.2')
  await startCodexTurn(host, { clientMessageId: 'last', body, turnOptions: { model: 'gpt-5.4' } })
  expect(host.budgetTurnModels?.model('thread', 'new-turn')).toBe('gpt-5.4')
  expect(host.budgetTurnModels?.model('thread', 'interrupted')).toBe('gpt-5.2')
  await expect(
    startCodexTurn(host, { clientMessageId: 'timeout', body, turnOptions: { model: 'gpt-5.2' } })
  ).rejects.toThrow('reply timed out')
  host.budgetTurnModels?.bindRequest('unrelated', 'thread', 'late-turn')
  expect(host.budgetTurnModels?.model('thread', 'late-turn')).toBeUndefined()
  host.budgetTurnModels?.bindRequest('timeout', 'thread', 'late-turn')
  expect(host.budgetTurnModels?.model('thread', 'late-turn')).toBe('gpt-5.2')
  host.budgetTurnModels?.bind('thread', 'late-turn', 'gpt-5.4')
  expect(host.budgetTurnModels?.model('thread', 'late-turn')).toBe('gpt-5.2')
})
