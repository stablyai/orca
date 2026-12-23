import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import type { ScriptedRelay } from './codex-shared-server-relayed.test-fixture'

export const RequestLine = lazyZodSchema(() =>
  z.object({
    id: z.number().optional(),
    method: z.string().optional(),
    params: z.record(z.string(), z.unknown()).optional()
  })
)

/** The results Codex gives the requests a shared server makes, as `fakeCodex` scripts them. */
export function answer(relay: ScriptedRelay, line: string, recordPlacement: boolean): void {
  const req = RequestLine.parse(JSON.parse(line))
  if (req.id === undefined || req.method === undefined) {
    return
  }
  const emit = (body: object) => relay.channel.emit(JSON.stringify(body))
  relay.requests.push(req.method)
  relay.payloads.push({ method: req.method, params: req.params })
  const after = relay.replyAfter?.(req.method)
  const reply = (result: unknown) => {
    const send = (error?: void | { code: number; message: string }) =>
      emit({ jsonrpc: '2.0', id: req.id, ...(error ? { error } : { result }) })
    void (after ? after.then(send) : send())
  }
  const result = relay.respond?.(req.method, req.params ?? {})
  if (result !== undefined) {
    reply(result)
  } else if (req.method === 'thread/start') {
    const id = recordPlacement ? randomUUID() : `thread-${relay.requests.length}`
    emit({ method: 'thread/started', params: { thread: { id } } })
    reply({ thread: { id } })
  } else if (recordPlacement && req.method === 'turn/start') {
    const turn = { id: `turn-${relay.requests.length}`, status: 'inProgress', items: [] }
    reply({ turn })
    const [threadId, clientId] = [req.params?.threadId, req.params?.clientUserMessageId]
    emit({ method: 'turn/started', params: { threadId, turn } })
    const item = {
      type: 'userMessage',
      id: `user-${turn.id}`,
      clientId,
      content: req.params?.input ?? []
    }
    emit({ method: 'item/completed', params: { threadId, turnId: turn.id, item } })
  } else if (req.method === 'thread/resume') {
    reply({ thread: { id: req.params?.threadId } })
  } else if (req.method === 'thread/unsubscribe') {
    reply({ status: 'unsubscribed' })
    if (typeof req.params?.threadId === 'string') {
      emit({ method: 'thread/closed', params: { threadId: req.params.threadId } })
    }
  } else if (['thread/backgroundTerminals/list', 'thread/loaded/list'].includes(req.method)) {
    reply({ data: [], nextCursor: null })
  } else {
    reply({})
  }
}
