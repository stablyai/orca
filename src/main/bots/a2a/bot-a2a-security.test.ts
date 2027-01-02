import type { BotConversationActsFor } from '../../runtime/orchestration/db/bot-requests/bot-conversation-acts-for-store'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { botA2aLaunchPolicy } from './bot-a2a-launch-policy'
import { botA2aService, registerBotA2a, stopBotA2a } from './bot-a2a-services'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { afterEach, expect, it } from 'vitest'
import { SendMessageRequest } from '@a2a-js/sdk'
import { ServerCallContext } from '@a2a-js/sdk/server'
import { ClientFactory, JsonRpcTransportFactory } from '@a2a-js/sdk/client'
import { BotA2aStore } from './bot-a2a-store'
import { BotA2aHandler } from './bot-a2a-handler'
import { botA2aHttp } from './bot-a2a-http'

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
})

it('withholds the owner state path when durable admission fails', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'orca-a2a-admission-'))
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }))
  const store = await BotA2aStore.open(directory)
  const publication = await store.publish('bot-a', 'http://localhost', 'Fixture')
  const client = await store.createClient('bot-a', 'Fixture client')
  const state = join(directory, 'bot-a2a.json')
  rmSync(state)
  mkdirSync(state)
  const service = new BotA2aHandler(
    store,
    () => true,
    async () => 'unexpected execution'
  )
  cleanups.push(() => service.stop())
  await expect(
    service.handler(publication, client.id, 'Fixture').sendMessage(
      SendMessageRequest.fromJSON({
        message: { messageId: 'first', role: 'ROLE_USER', parts: [{ text: 'Hello' }] }
      }),
      new ServerCallContext()
    )
  ).rejects.toMatchObject({ message: 'A2A persistence is unavailable; restart the host' })
})

it('isolates SDK callers and bots, persists deduplication and rejects revoked cached cards', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'orca-a2a-security-'))
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }))
  let store = await BotA2aStore.open(directory)
  const calls: string[] = []
  let service = new BotA2aHandler(
    store,
    () => true,
    async ({ text, context }) => {
      calls.push(context.sessionId)
      return `Fixture reply: ${text}`
    }
  )
  const server = createServer((request, response) => {
    if (!botA2aHttp(service, () => 'Fixture Bot')(request, response)) {
      response.writeHead(404).end()
    }
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  cleanups.push(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections()
        server.close(() => resolve())
      })
  )
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('No listener')
  }
  const origin = `http://127.0.0.1:${address.port}`
  await store.publish('bot-a', origin, 'Seeded SDK interoperability fixture')
  await store.publish('bot-b', origin, 'A second isolated bot')
  const alice = await store.createClient('bot-a', 'Alice')
  const bob = await store.createClient('bot-a', 'Bob')
  const other = await store.createClient('bot-b', 'Other')
  expect(readFileSync(join(directory, 'bot-a2a.json'), 'utf8')).not.toContain(alice.token)
  const client = (botId: string, token: string) =>
    new ClientFactory({
      transports: [
        new JsonRpcTransportFactory({
          fetchImpl: (input, init) => {
            const headers = new Headers(init?.headers)
            headers.set('Authorization', `Bearer ${token}`)
            return fetch(input, { ...init, headers })
          }
        })
      ]
    }).createFromUrl(`${origin}/a2a/${botId}/.well-known/agent-card.json`, '')
  const wire = async (method: string, version = '1.0') => {
    const response = await fetch(`${origin}/a2a/bot-a`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${alice.token}`,
        'Content-Type': 'Application/JSON; charset=utf-8',
        'A2A-Version': version
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 7,
        method,
        params: {
          message: { messageId: 'stream', role: 'ROLE_USER', parts: [{ text: 'Hello' }] },
          id: 'missing'
        }
      })
    })
    expect(response.status).toBe(200)
    return response.json()
  }
  for (const method of ['SendStreamingMessage', 'SubscribeToTask']) {
    expect(await wire(method)).toMatchObject({ jsonrpc: '2.0', id: 7, error: { code: -32004 } })
  }
  expect(await wire('SendMessage', '0.3')).toMatchObject({
    jsonrpc: '2.0',
    id: 7,
    error: { code: -32009 }
  })
  const a = await client('bot-a', alice.token)
  const b = await client('bot-a', bob.token)
  const c = await client('bot-b', other.token)
  const request = (messageId: string, text: string, contextId?: string) =>
    SendMessageRequest.fromJSON({
      message: {
        messageId,
        role: 'ROLE_USER',
        parts: [{ text }],
        ...(contextId ? { contextId } : {})
      }
    })
  const [first, concurrent] = await Promise.all([
    a.sendMessage(request('first', 'Hello')),
    a.sendMessage(request('first', 'Hello'))
  ])
  expect(concurrent).toEqual(first)
  if (!('messageId' in first)) {
    throw new Error('Expected direct reply')
  }
  expect(first.parts[0]?.content).toEqual({ $case: 'text', value: 'Fixture reply: Hello' })
  expect(first.contextId).not.toBe('')
  expect(await a.sendMessage(request('first', 'Hello'))).toEqual(first)
  await expect(a.sendMessage(request('first', 'Changed'))).rejects.toThrow()
  await expect(b.sendMessage(request('steal', 'Hello', first.contextId))).rejects.toThrow()
  await expect(c.sendMessage(request('steal', 'Hello', first.contextId))).rejects.toThrow()
  const followup = await a.sendMessage(request('followup', 'Again', first.contextId))
  expect(followup.contextId).toBe(first.contextId)
  expect(calls).toHaveLength(2)
  expect(calls[0]).toBe(calls[1])
  service.stop()
  store = await BotA2aStore.open(directory)
  service = new BotA2aHandler(
    store,
    () => true,
    async () => {
      throw new Error('Replay must not execute')
    }
  )
  expect(await a.sendMessage(request('first', 'Hello'))).toEqual(first)
  await store.revokeClient('bot-a', alice.id)
  await expect(a.sendMessage(request('first', 'Hello'))).rejects.toThrow()
  await store.unpublish('bot-a')
  expect((await fetch(`${origin}/a2a/bot-a/.well-known/agent-card.json`)).status).toBe(404)
  await expect(b.sendMessage(request('after-revoke', 'Hello'))).rejects.toThrow()
})

it('bounds history per client, reclaims revoked/deleted state and interrupts in-flight work', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'orca-a2a-lifecycle-'))
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }))
  const store = await BotA2aStore.open(directory)
  const publication = await store.publish('bot-a', 'http://localhost', 'Fixture')
  const alice = await store.createClient('bot-a', 'Alice')
  const bob = await store.createClient('bot-a', 'Bob')
  const admit = async (clientId: string, index: number) => {
    const id = `${clientId}-${index}`
    await store.admit(
      { id, sessionId: id, clientId, publicationId: publication.id },
      {
        key: id,
        contextId: id,
        publicationId: publication.id,
        clientId,
        fingerprint: id,
        replyId: id
      }
    )
  }
  for (let index = 0; index < 25; index++) {
    await admit(alice.id, index)
  }
  await expect(admit(alice.id, 25)).rejects.toThrow('Client history limit')
  const limited = new BotA2aHandler(
    store,
    () => true,
    async () => {
      throw new Error('Admission limit must prevent execution')
    }
  )
  try {
    await expect(
      limited.handler(publication, alice.id, 'Bot').sendMessage(
        SendMessageRequest.fromJSON({
          message: { messageId: 'over-limit', role: 'ROLE_USER', parts: [{ text: 'Hello' }] }
        }),
        new ServerCallContext()
      )
    ).rejects.toThrow('replace this client key to reset')
  } finally {
    limited.stop()
  }
  await expect(admit(bob.id, 0)).resolves.toBeUndefined()
  await store.revokeClient('bot-a', alice.id)
  expect(store.context(`${alice.id}-0`, publication.id, alice.id)).toBeUndefined()
  expect(store.receipt(`${alice.id}-0`)).toBeUndefined()
  let started!: () => void
  const ready = new Promise<void>((resolve) => {
    started = resolve
  })
  let aborted = false
  const service = new BotA2aHandler(
    store,
    () => true,
    ({ signal }) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener(
          'abort',
          () => {
            aborted = true
            reject(new Error('revoked'))
          },
          { once: true }
        )
        started()
      })
  )
  cleanups.push(() => service.stop())
  const execution = service.handler(publication, bob.id, 'Fixture').sendMessage(
    SendMessageRequest.fromJSON({
      message: { messageId: 'pending', role: 'ROLE_USER', parts: [{ text: 'Work' }] }
    }),
    new ServerCallContext()
  )
  const failed = expect(execution).rejects.toThrow('will not be repeated')
  await ready
  await store.revokeClient('bot-a', bob.id)
  await failed
  expect(aborted).toBe(true)
  expect(JSON.parse(readFileSync(join(directory, 'bot-a2a.json'), 'utf8'))).toMatchObject({
    contexts: [],
    receipts: []
  })
  await store.pruneBots(new Set())
  expect(store.publication('bot-a')).toBeUndefined()
})

function registeredProfile(root: string, profile: string, ids: string[]) {
  const bots = ids.map((id) => ({ id, name: id, agent: 'claude', paused: false }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the A2A registration and cleanup use this profile catalog subset.
  const runtime = {
    parts: {
      host: {
        store: {
          getProfileStorageDirectory: () => join(root, profile),
          getBotsIncludingPending: () => bots
        }
      },
      bots: { records: { enabled: () => true, list: () => bots }, onBotsWritten: () => () => {} }
    }
  } as unknown as OrcaRuntimeService
  registerBotA2a(runtime, root, () => true)
  cleanups.push(() => stopBotA2a(runtime))
  return runtime
}

it('isolates legacy publications and their history across profile restart order', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-a2a-profiles-'))
  cleanups.push(() => rmSync(root, { recursive: true, force: true }))
  const legacy = await BotA2aStore.open(root)
  const seed = async (id: string) => {
    const publication = await legacy.publish(id, 'http://localhost', 'Public')
    const client = await legacy.createClient(id, 'Fixture client')
    const context = { id, clientId: client.id, publicationId: publication.id, sessionId: id }
    await legacy.admit(context, {
      key: id,
      clientId: client.id,
      publicationId: publication.id,
      contextId: id,
      replyId: id,
      fingerprint: 'Fixture request'
    })
    await legacy.settle(id, { input: 'Question', reply: 'Answer' })
    return { id, publication, client, context }
  }
  const a = await seed('bot-a')
  const b = await seed('bot-b')
  const bytes = readFileSync(join(root, 'bot-a2a.json'), 'utf8')
  for (const order of [
    [a, b],
    [b, a]
  ]) {
    for (const entry of order) {
      const runtime = registeredProfile(root, entry.id, [entry.id])
      const { store } = await botA2aService(runtime)
      const other = entry === a ? b : a
      expect(store.publication(other.id)).toBeUndefined()
      expect(store.receipt(other.id)).toBeUndefined()
      expect(store.context(other.id, other.publication.id, other.client.id)).toBeUndefined()
      expect(store.authenticate(entry.id, entry.client.token)?.publication.id).toBe(
        entry.publication.id
      )
      expect(store.context(entry.id, entry.publication.id, entry.client.id)).toEqual(entry.context)
      expect(store.receipt(entry.id)?.reply).toBe('Answer')
      expect(store.conversation(entry.context)).toEqual([{ user: 'Question', assistant: 'Answer' }])
      const extra = await store.createClient(entry.id, 'Only this profile')
      expect(store.authenticate(entry.id, extra.token)?.publication.id).toBe(entry.publication.id)
      await stopBotA2a(runtime)
    }
  }
  expect(readFileSync(join(root, 'bot-a2a.json'), 'utf8')).toBe(bytes)
})

it('keeps confirmed owner launches available while corrupt publication state fails closed', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-a2a-corrupt-profile-'))
  cleanups.push(() => rmSync(root, { recursive: true, force: true }))
  writeFileSync(join(root, 'bot-a2a.json'), '{broken fixture')
  const runtime = registeredProfile(root, 'profile', ['bot'])
  const records = new Map<string, BotConversationActsFor>([
    ['owner', { actsFor: [{ kind: 'owner' }] }],
    ['external', { actsFor: [{ kind: 'external', source: 'a2a', clientId: 'client' }] }]
  ])
  const policy = botA2aLaunchPolicy(runtime, (id) => records.get(id))
  await expect(policy.verifyLaunch?.('owner', 'bot', false)).resolves.toBeUndefined()
  await expect(policy.verifyLaunch?.('external', 'bot', false)).rejects.toThrow(
    'authorization could not be confirmed'
  )
  await expect(policy.verifyLaunch?.('unknown', 'bot', false)).rejects.toThrow(
    'authorization could not be confirmed'
  )
  await expect(policy.verifyLaunch?.('owner', 'bot', true)).rejects.toThrow(
    'authorization could not be confirmed'
  )
})
