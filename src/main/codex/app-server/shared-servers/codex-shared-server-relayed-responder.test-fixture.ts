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
  const request = RequestLine.parse(JSON.parse(line))
  if (request.id === undefined || request.method === undefined) {
    return
  }
  relay.requests.push(request.method)
  relay.payloads.push({ method: request.method, params: request.params })
  const after = relay.replyAfter?.(request.method)
  const reply = (result: unknown) => {
    const send = (error?: void | { code: number; message: string }) =>
      relay.channel.emit(
        JSON.stringify({ jsonrpc: '2.0', id: request.id, ...(error ? { error } : { result }) })
      )
    if (after) {
      void after.then(send)
    } else {
      send()
    }
  }
  const result = relay.respond?.(request.method, request.params ?? {})
  if (result !== undefined) {
    reply(result)
  } else if (request.method === 'thread/start') {
    const id = recordPlacement ? randomUUID() : `thread-${relay.requests.length}`
    relay.channel.emit(JSON.stringify({ method: 'thread/started', params: { thread: { id } } }))
    reply({ thread: { id } })
  } else if (recordPlacement && request.method === 'turn/start') {
    const turn = { id: `turn-${relay.requests.length}`, status: 'inProgress', items: [] }
    reply({ turn })
    const threadId = request.params?.threadId
    relay.channel.emit(JSON.stringify({ method: 'turn/started', params: { threadId, turn } }))
    relay.channel.emit(
      JSON.stringify({
        method: 'item/completed',
        params: {
          threadId,
          turnId: turn.id,
          item: {
            type: 'userMessage',
            id: `user-${turn.id}`,
            clientId: request.params?.clientUserMessageId,
            content: request.params?.input ?? []
          }
        }
      })
    )
  } else if (request.method === 'thread/resume') {
    reply({ thread: { id: request.params?.threadId } })
  } else if (request.method === 'thread/unsubscribe') {
    reply({ status: 'unsubscribed' })
    if (typeof request.params?.threadId === 'string') {
      relay.channel.emit(
        JSON.stringify({ method: 'thread/closed', params: { threadId: request.params.threadId } })
      )
    }
  } else if (
    request.method === 'thread/backgroundTerminals/list' ||
    request.method === 'thread/loaded/list'
  ) {
    reply({ data: [], nextCursor: null })
  } else {
    reply({})
  }
}
