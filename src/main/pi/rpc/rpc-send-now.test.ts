import { expect, it, vi } from 'vitest'
import { JsonlRpcResponseError } from '../../jsonl-rpc/peer-reply'
import { PiRpcPromptDelivery } from './prompts/rpc-prompt-delivery'
import { piDeliverNowOf } from './rpc-send-now'
import type { PiRpcSession } from './rpc-session'

it('writes every cleared prompt again or settles it when the abort and a resend fail', async () => {
  const settled = vi.fn()
  const delivery = new PiRpcPromptDelivery({
    send: async () => {},
    settled,
    accepted: () => {},
    commandOnly: () => {},
    rejectedAfterAcceptance: () => {},
    failed: () => {}
  })
  for (const id of ['first', 'second']) {
    await delivery.submit(id, 1, { type: 'prompt', message: id })
  }
  const written: unknown[] = []
  const request = async (command: string, params: { message?: string }) => {
    if (command === 'clear_queue') {
      // As a sign-in retry would, after Pi already has the request.
      await delivery.submit('late', 1, { type: 'prompt', message: 'late' })
      return { steering: ['first', 'second'] }
    }
    if (command === 'abort') {
      throw new Error('Agent did not answer abort in time')
    }
    if (params.message === 'first') {
      throw new JsonlRpcResponseError(command, 'refused')
    }
    written.push(params)
    return {}
  }
  const session = {
    connection: { closed: false, request },
    turns: { working: true, compaction: { running: false }, delivery, stop: () => {} },
    dialogs: { cancelAll: () => {} }
  } as unknown as PiRpcSession

  const sent = await piDeliverNowOf(new Map([['chat', session]])).send({
    sessionId: 'chat',
    clientMessageId: 'second',
    fence: 1
  })

  expect(sent).toBe(false)
  expect(written).toEqual([{ message: 'second', streamingBehavior: 'steer' }])
  expect(settled.mock.calls.map(([id, outcome]) => [id, outcome.state])).toEqual([
    ['first', 'rejected']
  ])
  expect(delivery.unread().map((prompt) => prompt.id)).toEqual(['late', 'second'])
})
