import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { WebSocketServer } from 'ws'
import { _resetSecretStoreForTests, setSecretStore } from '../../shared/secure-storage/secret-store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { DingTalkInbox, settleDingTalkMessage } from './dingtalk-inbox'
import { DingTalkLocalHost } from './dingtalk-local-host'
import { DINGTALK_BOT_TOPIC } from './dingtalk-message'
import { connectDingTalkSocket } from './dingtalk-stream-client'

const credentials = { clientId: 'app-key', clientSecret: 'test-secret' }
let root: string
let host: DingTalkLocalHost | undefined

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(1_800_000_000_000)
  root = await mkdtemp(join(tmpdir(), 'orca-dingtalk-'))
  setSecretStore({
    isEncryptionAvailable: () => true,
    encryptString: (value) => Buffer.from(value),
    decryptString: (value) => value.toString(),
    describeProtectionGap: () => null,
    describeSealing: () => ({ kind: 'os-keychain' })
  })
})

afterEach(async () => {
  await host?.stop()
  host = undefined
  vi.useRealTimers()
  _resetSecretStoreForTests()
  await rm(root, { recursive: true, force: true })
})

function runtimeFor(enabled: () => boolean): OrcaRuntimeService {
  const fixture = fixtureFor(enabled)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only these runtime methods are reached without a seam.
  return fixture as OrcaRuntimeService
}

function fixtureFor(enabled: () => boolean) {
  return {
    bots: { enabled, list: () => [{ id: 'bot' }, { id: 'another' }] },
    notifyBotsChanged: () => {},
    ensureStructuredAgentSessionHost: async () => {},
    getExternalConversationSeam: () => null
  }
}

it('withholds ACK during shutdown or while disabled and ACKs only the durable owner inbox', async () => {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  try {
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') {
      throw new Error('No test socket address')
    }
    const endpoint = new URL(`ws://127.0.0.1:${address.port}`)
    let enabled = true
    let fenced = false
    const runtime = runtimeFor(() => enabled)
    const start = () =>
      new DingTalkLocalHost(
        runtime,
        root,
        () => fenced,
        (_credentials, hooks, signal) => connectDingTalkSocket(endpoint, hooks, signal, () => {})
      )
    host = start()
    const connected = once(server, 'connection')
    await host.configure('bot', credentials)
    const [peer] = await connected
    const { code } = await host.pair('bot')
    const callback = (envelope: string, id: string, text: string) =>
      JSON.stringify({
        specVersion: '1.0',
        type: 'CALLBACK',
        headers: { messageId: envelope, topic: DINGTALK_BOT_TOPIC },
        data: JSON.stringify({
          chatbotCorpId: 'org',
          senderCorpId: 'org',
          senderStaffId: 'owner',
          conversationId: 'dm',
          conversationType: '1',
          robotCode: 'app-key',
          msgId: id,
          createAt: 1_800_000_000_000,
          msgtype: 'text',
          text: { content: text }
        })
      })
    const nextAck = () => once(peer, 'message').then(([bytes]) => JSON.parse(bytes.toString()))
    const paired = nextAck()
    peer.send(callback('pair', 'command', `/pair ${code}`))
    expect(await paired).toMatchObject({ code: 200, headers: { messageId: 'pair' } })

    const ping = JSON.stringify({
      specVersion: '1.0',
      type: 'SYSTEM',
      headers: { topic: 'ping', messageId: 'heartbeat' },
      data: '{}'
    })
    for (const condition of ['fenced', 'disabled']) {
      fenced = condition === 'fenced'
      enabled = condition !== 'disabled'
      const acks: string[] = []
      const countAck = (bytes: Buffer) => acks.push(JSON.parse(bytes.toString()).headers.messageId)
      peer.on('message', countAck)
      peer.send(callback(condition, 'prompt', 'Durable request'))
      const heartbeat = nextAck()
      peer.send(ping)
      expect(await heartbeat).toMatchObject({ code: 200, headers: { messageId: 'heartbeat' } })
      expect((await new DingTalkInbox(root).read())?.pending).toEqual([])
      expect(acks).toEqual(['heartbeat'])
      peer.off('message', countAck)
    }

    enabled = true
    const ack = nextAck()
    peer.send(callback('retry-envelope', 'prompt', 'Durable request'))
    expect(await ack).toMatchObject({ code: 200, headers: { messageId: 'retry-envelope' } })
    const persisted = (await new DingTalkInbox(root).read())!.pending
    expect(persisted.map(({ text }) => text)).toEqual(['Durable request'])

    enabled = false
    const closed = once(peer, 'close')
    host.botsChanged()
    await closed
    await host.stop()
    const inbox = new DingTalkInbox(root)
    await inbox.change((state) => settleDingTalkMessage(state!, persisted[0].id))

    host = start()
    const reopened = once(server, 'connection')
    expect((await host.status('bot')).link).toBe('paired')
    expect(server.clients.size).toBe(0)
    enabled = true
    host.botsChanged()
    const [restart] = await reopened
    const replay = once(restart, 'message').then(([bytes]) => JSON.parse(bytes.toString()))
    restart.send(callback('new-envelope', 'prompt', 'Durable request'))
    expect(await replay).toMatchObject({ code: 200, headers: { messageId: 'new-envelope' } })
    expect((await new DingTalkInbox(root).read())?.pending).toEqual([])
  } finally {
    await host?.stop()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

it('recovers from invalid state without disconnecting another bot’s valid connection', async () => {
  await mkdir(join(root, 'dingtalk-local'))
  await writeFile(join(root, 'dingtalk-local', 'state.json'), '{')
  host = new DingTalkLocalHost(
    runtimeFor(() => false),
    root,
    () => false
  )
  expect((await host.status('bot')).link).toBe('unavailable')
  await host.disconnect('bot')
  expect((await host.status('bot')).link).toBe('unconfigured')
  await host.configure('another', credentials)
  await host.disconnect('bot')
  expect((await host.status('bot')).link).toBe('another-bot')
  expect((await new DingTalkInbox(root).read())?.botId).toBe('another')
})

it('lets only the connected bot dismiss a durable reply warning', async () => {
  const runtime = runtimeFor(() => false)
  host = new DingTalkLocalHost(runtime, root, () => false)
  await host.configure('bot', credentials)
  await host.stop()
  await new DingTalkInbox(root).change((state) => ({ ...state!, replyNeedsReview: true }))
  host = new DingTalkLocalHost(runtime, root, () => false)
  await host.dismissReplyReview('another')
  expect((await host.status('bot')).replyNeedsReview).toBe(true)
  expect((await host.dismissReplyReview('bot')).replyNeedsReview).toBe(false)
  expect((await new DingTalkInbox(root).read())?.replyNeedsReview).toBe(false)
})
