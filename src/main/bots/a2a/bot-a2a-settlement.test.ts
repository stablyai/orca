import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { SendMessageRequest } from '@a2a-js/sdk'
import { ServerCallContext } from '@a2a-js/sdk/server'
import { BotA2aStore } from './bot-a2a-store'
import { BotA2aHandler, type A2aExecution } from './bot-a2a-handler'

it('rolls back migrated sessions and pruned inputs when paused during durable settlement', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'a2a-settlement-'))
  let store = await BotA2aStore.open(directory)
  let enabled = true
  let runtime = 'claude'
  const calls: Parameters<A2aExecution>[0][] = []
  const createService = () =>
    new BotA2aHandler(
      store,
      () => enabled,
      async (input) => {
        calls.push(input)
        return input.text.length === 32_000 ? 'b'.repeat(64_000) : 'New reply'
      },
      () => runtime
    )
  let service = createService()
  try {
    const publication = await store.publish('bot', 'https://fixture.invalid', 'Public')
    const client = await store.createClient('bot', 'Alice')
    const send = async (messageId: string, text: string, contextId?: string) => {
      const result = await service.handler(publication, client.id, 'Bot').sendMessage(
        SendMessageRequest.fromJSON({
          message: { messageId, role: 'ROLE_USER', contextId, parts: [{ text }] }
        }),
        new ServerCallContext()
      )
      if (!('messageId' in result)) {
        throw new Error('Expected reply')
      }
      return result
    }
    const first = await send('first', 'a'.repeat(32_000))
    const original = store.context(first.contextId, publication.id, client.id)!
    runtime = 'pi'
    const stop = store.onChange(() => {
      if (store.context(first.contextId, publication.id, client.id)?.runtime === 'pi') {
        enabled = false
      }
    })
    await expect(send('paused-switch', 'Migration', first.contextId)).rejects.toThrow(
      'will not be repeated'
    )
    stop()
    service.stop()
    store = await BotA2aStore.open(directory)
    expect(store.context(first.contextId, publication.id, client.id)).toEqual(original)
    expect(store.conversation(original)).toEqual([
      { user: 'a'.repeat(32_000), assistant: 'b'.repeat(64_000) }
    ])
    enabled = true
    service = createService()
    await expect(send('paused-switch', 'Migration', first.contextId)).rejects.toThrow(
      'will not be repeated'
    )
    const recovered = await send('retry-switch', 'Continue', first.contextId)
    expect(recovered.contextId).toBe(first.contextId)
    expect(calls.at(-1)?.fresh).toBe(true)
    expect(calls.at(-1)?.context.sessionId).not.toBe(calls.at(-2)?.context.sessionId)
    expect(calls.at(-1)?.history).toEqual([
      { user: 'a'.repeat(32_000), assistant: 'b'.repeat(64_000) }
    ])
    const reloaded = await BotA2aStore.open(directory)
    expect(reloaded.context(first.contextId, publication.id, client.id)?.runtime).toBe('pi')
    expect(reloaded.conversation(original)).toEqual([{ user: 'Continue', assistant: 'New reply' }])
  } finally {
    service.stop()
    await rm(directory, { recursive: true, force: true })
  }
})
