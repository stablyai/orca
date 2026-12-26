import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { SendMessageRequest } from '@a2a-js/sdk'
import { ServerCallContext } from '@a2a-js/sdk/server'
import { BotA2aStore } from './bot-a2a-store'
import { BotA2aExecutionRefusal, BotA2aHandler, type A2aExecution } from './bot-a2a-handler'

it('moves only the caller-visible conversation across runtimes and aborts a runtime change in flight', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-a2a-switch-'))
  let store = await BotA2aStore.open(directory)
  let runtime = 'claude'
  const calls: Parameters<A2aExecution>[0][] = []
  const started = Promise.withResolvers<void>()
  let aborted = false
  const createService = () =>
    new BotA2aHandler(
      store,
      () => true,
      async (input) => {
        calls.push(input)
        if (input.text === 'fail') {
          throw new Error('Launch failed')
        }
        if (input.text === 'Other account') {
          throw new BotA2aExecutionRefusal('historyInOtherAccount')
        }
        if (input.text === 'Recover missing history' && !input.fresh) {
          throw new BotA2aExecutionRefusal('savedConversationMissing')
        }
        if (input.text === 'wait') {
          return new Promise((_resolve, reject) => {
            input.signal.addEventListener(
              'abort',
              () => {
                aborted = true
                reject(new Error('runtime changed'))
              },
              { once: true }
            )
            started.resolve()
          })
        }
        return `Reply to ${input.text}`
      },
      () => runtime
    )
  let service = createService()
  try {
    const publication = await store.publish('bot', 'https://fixture.invalid', 'Public instructions')
    const alice = await store.createClient('bot', 'Alice')
    const bob = await store.createClient('bot', 'Bob')
    const send = async (caller: string, messageId: string, text: string, contextId?: string) => {
      const result = await service.handler(publication, caller, 'Bot').sendMessage(
        SendMessageRequest.fromJSON({
          message: { messageId, role: 'ROLE_USER', contextId, parts: [{ text }] }
        }),
        new ServerCallContext()
      )
      if (!('messageId' in result)) {
        throw new Error('Expected message')
      }
      return result
    }
    const first = await send(alice.id, 'a1', 'Alice data')
    const other = await send(bob.id, 'b1', 'Bob private data')
    const oldSession = calls[0]!.context.sessionId
    runtime = 'pi'
    service.refreshAuthorization()
    await expect(send(alice.id, 'cross-client', 'Leak', other.contextId)).rejects.toThrow(
      'Context is unavailable'
    )
    await expect(send(alice.id, 'failed-switch', 'fail', first.contextId)).rejects.toThrow(
      'will not be repeated'
    )
    expect(store.context(first.contextId, publication.id, alice.id)?.sessionId).toBe(oldSession)
    service.stop()
    store = await BotA2aStore.open(directory)
    service = createService()
    expect(store.context(first.contextId, publication.id, alice.id)?.runtime).toBe('claude')
    const next = await send(alice.id, 'a2', 'Continue', first.contextId)
    expect(next.contextId).toBe(first.contextId)
    expect(calls.at(-1)).toMatchObject({
      fresh: true,
      history: [{ user: 'Alice data', assistant: 'Reply to Alice data' }]
    })
    expect(calls.at(-1)!.context.sessionId).not.toBe(oldSession)
    expect(await send(alice.id, 'a2', 'Continue', first.contextId)).toEqual(next)
    expect(calls).toHaveLength(4)
    const reloaded = await BotA2aStore.open(directory)
    expect(
      reloaded.conversation(reloaded.context(first.contextId, publication.id, alice.id)!)
    ).toEqual([
      { user: 'Alice data', assistant: 'Reply to Alice data' },
      { user: 'Continue', assistant: 'Reply to Continue' }
    ])
    runtime = 'claude'
    const pending = send(alice.id, 'a3', 'wait', first.contextId)
    const failed = expect(pending).rejects.toThrow('will not be repeated')
    await started.promise
    runtime = 'codex'
    service.refreshAuthorization()
    await failed
    expect(aborted).toBe(true)
    service.stop()
    store = await BotA2aStore.open(directory)
    service = createService()
    expect(store.context(first.contextId, publication.id, alice.id)?.runtime).toBe('pi')
    runtime = 'claude'
    const recovered = await send(alice.id, 'recovered', 'Retry switch', first.contextId)
    expect(recovered.contextId).toBe(first.contextId)
    expect(calls.at(-1)?.history).toEqual([
      { user: 'Alice data', assistant: 'Reply to Alice data' },
      { user: 'Continue', assistant: 'Reply to Continue' }
    ])
    const beforeFailure = store.context(first.contextId, publication.id, alice.id)!
    await expect(send(alice.id, 'failed-current', 'fail', first.contextId)).rejects.toThrow(
      'will not be repeated'
    )
    service.stop()
    store = await BotA2aStore.open(directory)
    service = createService()
    const afterFailure = await send(
      alice.id,
      'recover-current',
      'Fresh after failure',
      first.contextId
    )
    expect(afterFailure.contextId).toBe(first.contextId)
    expect(calls.at(-1)?.fresh).toBe(true)
    expect(calls.at(-1)?.context.sessionId).not.toBe(beforeFailure.sessionId)
    expect(calls.at(-1)?.history?.some((entry) => entry.user === 'fail')).toBe(false)
    const retainedSession = calls.at(-1)!.context.sessionId
    await expect(send(alice.id, 'other-account', 'Other account', first.contextId)).rejects.toThrow(
      'will not be repeated'
    )
    await send(alice.id, 'account-restored', 'Continue under the original account', first.contextId)
    expect(calls.at(-1)).toMatchObject({
      fresh: false,
      context: { sessionId: retainedSession }
    })
    await send(alice.id, 'missing-transcript', 'Recover missing history', first.contextId)
    const restored = calls.at(-1)!
    expect(restored.fresh).toBe(true)
    expect(restored.context.sessionId).not.toBe(retainedSession)
    expect(restored.history?.[0]).toEqual({ user: 'Alice data', assistant: 'Reply to Alice data' })
    expect(JSON.stringify(restored.history)).not.toContain('Bob private data')
    runtime = 'codex'
    await expect(send(alice.id, 'a4', 'No fallback', first.contextId)).rejects.toThrow(
      'reply-only boundary'
    )
    expect(store.publication('bot')?.id).toBe(publication.id)
    await store.revokeClient('bot', alice.id)
    expect(store.authenticate('bot', alice.token)).toBeNull()
    expect(store.context(first.contextId, publication.id, alice.id)).toBeUndefined()
  } finally {
    service.stop()
    await rm(directory, { recursive: true, force: true })
  }
})
