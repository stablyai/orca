import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { SendMessageRequest } from '@a2a-js/sdk'
import { ServerCallContext } from '@a2a-js/sdk/server'
import { BotA2aStore } from './bot-a2a-store'
import { BotA2aHandler, type A2aExecution } from './bot-a2a-handler'
import * as durableWrite from '../../filesystem/owner-only-durable-file-write'

it('fails opening an initialized store when the recovery write encounters ENOENT', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'a2a-recovery-write-'))
  try {
    const store = await BotA2aStore.open(directory)
    const publication = await store.publish('bot', 'https://fixture.invalid', 'Public')
    const client = await store.createClient('bot', 'Alice')
    const context = {
      id: 'context',
      sessionId: 'session',
      publicationId: publication.id,
      clientId: client.id
    }
    await store.admit(context, {
      key: 'receipt',
      publicationId: publication.id,
      clientId: client.id,
      contextId: context.id,
      fingerprint: 'fingerprint',
      replyId: 'reply'
    })
    const before = readFileSync(join(directory, 'bot-a2a.json'), 'utf8')
    const writer = vi
      .spyOn(durableWrite, 'writeOwnerOnlyFileDurable')
      .mockRejectedValueOnce(
        Object.assign(new Error('Fixture recovery write failed'), { code: 'ENOENT' })
      )
    try {
      await expect(BotA2aStore.open(directory)).rejects.toMatchObject({ code: 'ENOENT' })
    } finally {
      writer.mockRestore()
    }
    expect(readFileSync(join(directory, 'bot-a2a.json'), 'utf8')).toBe(before)
    expect(
      (await BotA2aStore.open(directory)).authenticate('bot', client.token)?.publication.id
    ).toBe(publication.id)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

it('prunes only the publication identities observed before a queued replacement', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'a2a-prune-generation-'))
  try {
    const store = await BotA2aStore.open(directory)
    const original = await store.publish('bot', 'https://fixture.invalid', 'Original')
    await store.publish('deleted-bot', 'https://fixture.invalid', 'Deleted')
    const removal = store.unpublish('bot')
    const replacement = store.publish('bot', 'https://fixture.invalid', 'Replacement')
    const prune = store.pruneBots(new Set())
    const [, successor] = await Promise.all([removal, replacement, prune])
    expect(successor.id).not.toBe(original.id)
    const reopened = await BotA2aStore.open(directory)
    expect(reopened.publication('bot')?.id).toBe(successor.id)
    expect(reopened.publication('deleted-bot')).toBeUndefined()
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

it('rolls back migrated sessions and pruned inputs when paused during durable settlement', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'a2a-settlement-'))
  let store = await BotA2aStore.open(directory)
  let enabled = true
  let runtime = 'claude'
  let pauseDuringPrepare = false
  let prepared = ''
  const calls: Parameters<A2aExecution>[0][] = []
  const createService = () =>
    new BotA2aHandler(
      store,
      () => {
        if (pauseDuringPrepare) {
          const disk = readFileSync(join(directory, 'bot-a2a.json'), 'utf8')
          if (
            JSON.parse(disk).receipts.some((receipt: { error?: string }) =>
              receipt.error?.startsWith('Settlement was interrupted')
            )
          ) {
            prepared = disk
            enabled = false
          }
        }
        return enabled
      },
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
    pauseDuringPrepare = true
    const observed: (string | undefined)[] = []
    const stop = store.onChange(() => {
      observed.push(store.context(first.contextId, publication.id, client.id)?.runtime)
    })
    await expect(send('paused-switch', 'Migration', first.contextId)).rejects.toThrow(
      'will not be repeated'
    )
    stop()
    expect(observed).not.toContain('pi')
    expect(JSON.parse(prepared).contexts[0].runtime).toBe('claude')
    const crashedDirectory = await mkdtemp(join(tmpdir(), 'a2a-settlement-crash-'))
    try {
      await writeFile(join(crashedDirectory, 'bot-a2a.json'), prepared)
      const crashed = await BotA2aStore.open(crashedDirectory)
      expect(crashed.context(first.contextId, publication.id, client.id)).toEqual({
        ...original,
        sessionInterrupted: true
      })
      expect(crashed.conversation(original)).toEqual([
        { user: 'a'.repeat(32_000), assistant: 'b'.repeat(64_000) }
      ])
      expect(crashed.receipt(JSON.parse(prepared).receipts.at(-1).key)?.reply).toBeUndefined()
      expect(crashed.receipt(JSON.parse(prepared).receipts.at(-1).key)?.error).toContain(
        'interrupted'
      )
    } finally {
      await rm(crashedDirectory, { recursive: true, force: true })
    }
    service.stop()
    store = await BotA2aStore.open(directory)
    expect(store.context(first.contextId, publication.id, client.id)).toEqual(original)
    expect(store.conversation(original)).toEqual([
      { user: 'a'.repeat(32_000), assistant: 'b'.repeat(64_000) }
    ])
    enabled = true
    pauseDuringPrepare = false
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

it('rejects an already-revoked queued settlement without publishing or changing durable state', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'a2a-queued-settlement-'))
  try {
    const store = await BotA2aStore.open(directory)
    const publication = await store.publish('bot', 'https://fixture.invalid', 'Public')
    const client = await store.createClient('bot', 'Alice')
    const context = {
      id: 'context',
      publicationId: publication.id,
      clientId: client.id,
      sessionId: 'session'
    }
    await store.admit(context, {
      key: 'request',
      publicationId: publication.id,
      clientId: client.id,
      fingerprint: 'hash',
      contextId: context.id,
      replyId: 'reply'
    })
    const before = readFileSync(join(directory, 'bot-a2a.json'), 'utf8')
    let notifications = 0
    const stop = store.onChange(() => {
      notifications += 1
    })
    let authorized = true
    const pending = store.settle(
      'request',
      { reply: 'No delivery', input: 'No input' },
      undefined,
      context,
      () => authorized
    )
    authorized = false
    await expect(pending).rejects.toThrow('Access was revoked during settlement')
    stop()
    expect(notifications).toBe(0)
    expect(readFileSync(join(directory, 'bot-a2a.json'), 'utf8')).toBe(before)
    expect(store.receipt('request')?.reply).toBeUndefined()
    const reloaded = await BotA2aStore.open(directory)
    expect(reloaded.context(context.id, publication.id, client.id)?.sessionInterrupted).toBe(true)
    expect(reloaded.receipt('request')?.error).toContain('interrupted')
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

it('never commits a reply if authorization was interrupted during settlement', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'a2a-interrupted-settlement-'))
  const store = await BotA2aStore.open(directory)
  const publication = await store.publish('bot', 'https://fixture.invalid', 'Public')
  const client = await store.createClient('bot', 'Alice')
  let runtime = 'claude'
  const service = new BotA2aHandler(
    store,
    () => true,
    async () => 'Uncommitted reply',
    () => runtime
  )
  const write = durableWrite.writeOwnerOnlyFileDurable
  const writer = vi
    .spyOn(durableWrite, 'writeOwnerOnlyFileDurable')
    .mockImplementation(async (file, contents) => {
      await write(file, contents)
      if (contents.includes('Settlement was interrupted')) {
        runtime = 'pi'
        service.refreshAuthorization()
        runtime = 'claude'
      }
    })
  try {
    const send = async () =>
      service.handler(publication, client.id, 'Bot').sendMessage(
        SendMessageRequest.fromJSON({
          message: { messageId: 'first', role: 'ROLE_USER', parts: [{ text: 'Hello' }] }
        }),
        new ServerCallContext()
      )
    await expect(send()).rejects.toThrow('will not be repeated')
    await expect(send()).rejects.toThrow('will not be repeated')
    const key = JSON.stringify([publication.id, client.id, 'first'])
    const reloaded = await BotA2aStore.open(directory)
    expect(reloaded.receipt(key)?.reply).toBeUndefined()
    expect(reloaded.receipt(key)?.error).toContain('will not be repeated')
  } finally {
    writer.mockRestore()
    service.stop()
    await rm(directory, { recursive: true, force: true })
  }
})
