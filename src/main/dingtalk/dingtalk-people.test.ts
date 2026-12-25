import { randomUUID } from 'node:crypto'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { _resetSecretStoreForTests } from '../../shared/secure-storage/secret-store'
import { makeTestBot } from '../bots/bot.test-fixture'
import { OrcaRuntimeService } from '../runtime/orca-runtime'
import { BOT_DINGTALK_METHODS } from '../runtime/rpc/methods/bots-dingtalk'
import { exchangeFrame, fakeDingTalkServer } from './__tests__/fake-dingtalk-server'
import { installTestSecretStore } from './__tests__/test-secret-store'
import { DingTalkCredentialStore } from './dingtalk-credential-store'
import { installDingTalkHost } from './dingtalk-host-install'
import { DingTalkHttp } from './dingtalk-http'
import { DingTalkOpenApi } from './dingtalk-open-api'
import { DingTalkPeople } from './dingtalk-people'

const searchPath = '/v1.0/contact/users/search'
const detailPath = '/topapi/v2/user/get'
const clientId = 'fixture-client'
const botId = 'bot'
const ownerStaffId = 'owner-taint'
const app = {
  botId,
  clientId,
  clientSecret: 'secret-taint',
  installationId: randomUUID(),
  ownerStaffId
}
const state = BOT_DINGTALK_METHODS.find((method) => method.name === 'bots.dingtalk.state')!
const people = BOT_DINGTALK_METHODS.find((method) => method.name === 'bots.dingtalk.people')!
const disconnect = BOT_DINGTALK_METHODS.find(
  (method) => method.name === 'bots.dingtalk.disconnect'
)!
const diagnostics = BOT_DINGTALK_METHODS.find(
  (method) => method.name === 'bots.dingtalk.diagnostics'
)!
const person = { staffId: 'member-taint', name: 'Alex-taint' }

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  _resetSecretStoreForTests()
})

async function start() {
  vi.stubEnv('ORCA_DINGTALK_CONNECTOR', '1')
  installTestSecretStore()
  const directory = await mkdtemp(join(tmpdir(), 'orca-people-'))
  const folder = join(directory, 'dingtalk')
  const store = new DingTalkCredentialStore(join(folder, 'apps.enc'))
  await store.put(app)
  const server = await fakeDingTalkServer()
  const runtime = new OrcaRuntimeService()
  const ctx = { runtime }
  let bot = makeTestBot({ id: botId, dingtalkApp: { clientId } })
  const install = () =>
    installDingTalkHost(
      runtime,
      directory,
      {
        getBots: () => [bot],
        updateBot: async (_id, edit) => {
          const { dingtalkApp, members } = edit(bot)
          bot = { ...bot, dingtalkApp, members: members ?? bot.members }
          return bot
        },
        seam: () => null,
        host: () => ({}),
        changed: () => {},
        http: { baseUrl: server.url, fetch },
        allowLoopback: true
      },
      () => true
    )
  const ready = server.nextSocket()
  let stop = install()
  await state.handler(undefined, ctx)
  const socket = await ready
  const lookup = (query: string, id = clientId) => people.handler({ clientId: id, query }, ctx)
  const mention = async (id: string, corp: string, sender = person) => {
    await exchangeFrame(socket, 'CALLBACK', '/v1.0/im/bot/messages/get', id, {
      msgId: id,
      msgtype: 'text',
      text: { content: 'question' },
      senderStaffId: sender.staffId,
      senderNick: sender.name,
      senderCorpId: corp,
      chatbotCorpId: 'org',
      conversationType: '2',
      conversationId: 'room',
      isInAtList: true
    })
  }
  return {
    server,
    lookup,
    mention,
    ctx,
    folder,
    restart: async () => {
      stop()
      const next = server.nextSocket()
      stop = install()
      await state.handler(undefined, ctx)
      await next
    },
    close: async () => {
      stop()
      await server.close()
      await rm(directory, { recursive: true, force: true })
    }
  }
}

const found = (members: (typeof person)[]) => ({ ok: true, value: { people: members } })

it('remembers a denied teammate but never a foreign sender, survives restart and clears on disconnect', async () => {
  const host = await start()
  try {
    await host.mention('foreign', 'outside', { staffId: 'foreign', name: 'Outside' })
    const denial = host.server.nextRequest('/v1.0/robot/groupMessages/send')
    await host.mention('denied', 'org')
    await denial
    expect(await host.lookup('')).toEqual(found([person]))
    expect(await host.lookup('', 'other-client')).toEqual(found([]))
    expect(host.server.requests.some((r) => r.path === searchPath)).toBe(false)
    const file = (await readdir(host.folder)).find((entry) => entry.startsWith('people-'))!
    expect((await readFile(join(host.folder, file))).includes('taint')).toBe(false)
    await host.restart()
    expect(await host.lookup('')).toEqual(found([person]))
    expect(await disconnect.handler({ botId }, host.ctx)).toMatchObject({ ok: true })
    expect(await readdir(host.folder)).not.toContain(file)
    expect(await host.lookup('')).toEqual(found([]))
  } finally {
    await host.close()
  }
})

it('merges verified IDs by name, excludes the owner and keeps personal fields out of diagnostics and logs', async () => {
  const host = await start()
  const output: unknown[] = []
  for (const key of ['debug', 'info', 'log', 'warn', 'error'] as const) {
    vi.spyOn(console, key).mockImplementation((...args) => {
      output.push(args)
    })
  }
  try {
    const denial = host.server.nextRequest('/v1.0/robot/groupMessages/send')
    await host.mention('member', 'org')
    await denial
    const ids = [person.staffId, ownerStaffId, 'other-taint']
    const idsResponse = { json: { list: [...ids, ...ids] } }
    host.server.reply(searchPath, idsResponse, idsResponse)
    host.server.reply('/gettoken', { json: { access_token: 'fixture-token', expires_in: 7200 } })
    const names = ['Alex-taint', 'Alex Owner-taint', 'Alex Teammate-taint']
    host.server.respond(detailPath, ({ userid }) => ({
      json: { errcode: 0, result: { userid, name: names[ids.indexOf(String(userid))] } }
    }))
    const expected = found([person, { staffId: 'other-taint', name: 'Alex Teammate-taint' }])
    expect(await host.lookup('aLeX')).toEqual(expected)
    expect(await host.lookup('alex')).toEqual(expected)
    expect(host.server.requests.find((r) => r.path === searchPath)?.body).toEqual({
      queryWord: 'aLeX',
      offset: 0,
      size: 20
    })
    expect(host.server.requests.filter((r) => r.path === detailPath)).toHaveLength(3)
    expect(await host.lookup('')).toEqual(found([person]))
    expect(await host.lookup('arbitrary name')).toEqual(found([]))
    expect(await state.handler(undefined, host.ctx)).toMatchObject({
      value: [{ ownerName: 'Alex Owner-taint', deliveryRejected: false }]
    })
    expect(JSON.stringify(await diagnostics.handler(undefined, host.ctx))).not.toContain('taint')
    expect(JSON.stringify(output)).not.toContain('taint')
  } finally {
    await host.close()
  }
})

it.each([
  { status: 403, json: { code: 'Forbidden' } },
  { status: 400, json: { code: 'InvalidPermission' } },
  { status: 200, json: { errcode: 60011, errmsg: 'private-taint' } }
])('falls back to recent people on $status and remembers the denial per app', async (reply) => {
  const host = await start()
  try {
    const denial = host.server.nextRequest('/v1.0/robot/groupMessages/send')
    await host.mention('local', 'org')
    await denial
    host.server.reply(searchPath, reply)
    expect(await host.lookup('ALEX')).toEqual(found([person]))
    expect(await host.lookup('ex')).toEqual(found([person]))
    expect(await host.lookup('not a member')).toEqual(found([]))
    expect(host.server.requests.filter((r) => r.path === searchPath)).toHaveLength(1)
    expect(await state.handler(undefined, host.ctx)).toMatchObject({
      value: [{ deliveryRejected: false }]
    })
  } finally {
    await host.close()
  }
})

it('falls back without exposing unresolved accounts if profile reads are denied', async () => {
  const host = await start()
  try {
    const denial = host.server.nextRequest('/v1.0/robot/groupMessages/send')
    await host.mention('local', 'org')
    await denial
    host.server.reply(searchPath, { json: { list: ['alex-unknown', 'alex-other'] } })
    host.server.reply('/gettoken', { json: { access_token: 'fixture-token' } })
    host.server.reply(detailPath, { json: { errcode: 60011, errmsg: 'profile-denied' } })
    expect(await host.lookup('alex')).toEqual(found([person]))
    expect(await host.lookup('alex-unknown')).toEqual(found([]))
    expect(host.server.requests.filter((r) => r.path === detailPath)).toHaveLength(1)
    expect(host.server.requests.filter((r) => r.path === searchPath)).toHaveLength(1)
    expect(await state.handler(undefined, host.ctx)).toMatchObject({
      value: [{ deliveryRejected: false }]
    })
  } finally {
    await host.close()
  }
})

it('bounds directory matches and never pairs one account with another account’s name', async () => {
  const host = await start()
  try {
    const ids = Array.from({ length: 20 }, (_, i) => `user-${i}`)
    host.server.reply(searchPath, { json: { list: ids } })
    host.server.reply('/gettoken', { json: { access_token: 'fixture-token' } })
    host.server.respond(detailPath, ({ userid }) => {
      const i = ids.indexOf(String(userid))
      return { json: { result: { userid: i === 0 ? 'wrong-id' : userid, name: `Person ${i}` } } }
    })
    const result = await host.lookup('Person')
    if (!result.ok) {
      throw new Error(result.error)
    }
    expect(result.value.people).toHaveLength(9)
    expect(host.server.requests.filter((r) => r.path === detailPath)).toHaveLength(10)
    expect(result.value.people[0]).toEqual({ staffId: 'user-1', name: 'Person 1' })
    expect(result.value.people.at(-1)).toEqual({ staffId: 'user-9', name: 'Person 9' })
  } finally {
    await host.close()
  }
})

it('retains the latest 200 senders, records owner names and isolates installations offline', async () => {
  installTestSecretStore()
  const folder = await mkdtemp(join(tmpdir(), 'orca-seen-'))
  const path = join(folder, 'apps.enc')
  const open = (installationId = app.installationId) =>
    new DingTalkPeople(path, { ...app, installationId }, () => {}, new AbortController().signal)
  const api = new DingTalkOpenApi(
    new DingTalkHttp({
      fetch: async () => {
        throw new Error('offline')
      }
    }),
    app
  )
  try {
    const recent = open()
    await recent.remember(ownerStaffId, 'Owner name')
    for (let index = 0; index < 200; index++) {
      await recent.remember(String(index), `Person ${index}`)
    }
    await recent.remember('0', 'Updated')
    await recent.remember('200', 'Newest')
    const restored = open()
    const list = await restored.list('', api.directory)
    expect(list).toHaveLength(200)
    expect(list.slice(0, 2)).toEqual([
      { staffId: '200', name: 'Newest' },
      { staffId: '0', name: 'Updated' }
    ])
    expect(list.some((entry) => entry.staffId === '1')).toBe(false)
    expect(restored.ownerName).toBe('Owner name')
    expect(await restored.list('updated', api.directory)).toEqual([
      { staffId: '0', name: 'Updated' }
    ])
    expect(api.deliveryRejected).toBe(false)
    expect(await open(randomUUID()).list('', api.directory)).toEqual([])
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})
