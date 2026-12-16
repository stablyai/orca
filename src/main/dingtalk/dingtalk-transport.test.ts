import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { exchangeFrame, fakeDingTalkServer } from './__tests__/fake-dingtalk-server'
import { DingTalkDiagnostics } from './dingtalk-diagnostics'
import { DingTalkHttp } from './dingtalk-http'
import {
  DINGTALK_MESSAGE_TTL_MS,
  DingTalkMessageLedger,
  dingTalkReceiptKey
} from './dingtalk-message-ledger'
import { DingTalkOpenApi } from './dingtalk-open-api'
import { DingTalkStream, openDingTalkGateway } from './dingtalk-stream'

const credentials = { clientId: 'fixture', clientSecret: 'secret-taint' }

describe('DingTalk transport', () => {
  it('keeps a robot send rejection visible until the next successful proactive message', async () => {
    const server = await fakeDingTalkServer()
    try {
      const http = new DingTalkHttp({ baseUrl: server.url, fetch })
      const api = new DingTalkOpenApi(http, credentials)
      const target = { kind: 'dm', id: 'fixture' } as const
      server.reply('/v1.0/robot/oToMessages/batchSend', {
        status: 400,
        json: { code: 'invalidParameter.robotCode.notExsit' }
      })
      await expect(api.sendMarkdown(target, 'reply')).rejects.toMatchObject({ kind: 'rejected' })
      expect(api.deliveryRejected).toBe(true)
      await api.react('conversation', 'message', '🥳Done')
      expect(api.deliveryRejected).toBe(true)
      expect(new DingTalkOpenApi(http, credentials).deliveryRejected).toBe(false)
      await api.sendMarkdown(target, 'retry after publishing')
      expect(api.deliveryRejected).toBe(false)
    } finally {
      await server.close()
    }
  })

  it('clears a Markdown rejection only after an AI card reply finishes successfully', async () => {
    const server = await fakeDingTalkServer()
    try {
      const api = new DingTalkOpenApi(new DingTalkHttp({ baseUrl: server.url, fetch }), credentials)
      const target = { kind: 'dm', id: 'fixture' } as const
      server.reply('/v1.0/robot/oToMessages/batchSend', {
        status: 400,
        json: { code: 'invalidParameter.robotCode.notExsit' }
      })
      await expect(api.sendMarkdown(target, 'paired')).rejects.toMatchObject({ kind: 'rejected' })
      expect(api.deliveryRejected).toBe(true)

      await api.createCard(target, 'first')
      await api.updateCard('first', 'preview', 'stream')
      expect(api.deliveryRejected).toBe(true)
      server.reply('/v1.0/card/instances', { status: 403, json: { code: 'Forbidden' } })
      await expect(api.updateCard('first', 'answer', 'done')).rejects.toMatchObject({
        kind: 'rejected'
      })
      await api.updateCard('first', 'failed to deliver', 'failed')
      expect(api.deliveryRejected).toBe(true)

      await api.createCard(target, 'second')
      await api.updateCard('second', 'answer', 'done')
      expect(api.deliveryRejected).toBe(false)
    } finally {
      await server.close()
    }
  })

  it('answers system pings, ACKs redelivery without dispatching it and reopens on disconnect', async () => {
    const server = await fakeDingTalkServer()
    const diagnostics = new DingTalkDiagnostics()
    const events: unknown[] = []
    const client = new DingTalkStream({
      http: new DingTalkHttp({ baseUrl: server.url, fetch }),
      credentials,
      diagnostics,
      onState: () => undefined,
      onMessage: async (event) => {
        events.push(event)
      },
      allowLoopback: true
    })
    try {
      const socketReady = server.nextSocket()
      client.start()
      const socket = await socketReady
      const topic = '/v1.0/im/bot/messages/get'
      const event = {
        msgId: 'fixture-msg',
        text: { content: 'prompt-taint' },
        senderNick: 'user-taint'
      }
      expect(
        await exchangeFrame(socket, 'SYSTEM', 'ping', 'heartbeat', { opaque: 'check' })
      ).toEqual({
        code: 200,
        headers: { messageId: 'heartbeat', contentType: 'application/json' },
        message: 'OK',
        data: '{"opaque":"check"}'
      })
      await exchangeFrame(socket, 'CALLBACK', topic, 'first', event)
      const reconnected = server.nextSocket()
      socket.send(JSON.stringify({ type: 'SYSTEM', headers: { topic: 'disconnect' } }))
      const next = await reconnected
      await exchangeFrame(next, 'CALLBACK', topic, 'first', event)
      expect(events).toEqual([event])
      const exported = diagnostics.export()
      expect(JSON.parse(exported).counters).toMatchObject({ reconnect: 1, duplicate: 1 })
      expect(exported).not.toContain('taint')
    } finally {
      client.stop()
      await server.close()
    }
  })

  it('retries QpsLimit, separates permission and credential failures, and redacts business bodies', async () => {
    const server = await fakeDingTalkServer()
    try {
      const diagnostics = new DingTalkDiagnostics()
      const http = new DingTalkHttp({
        baseUrl: server.url,
        fetch,
        onFailure: (kind) => diagnostics.record(kind)
      })
      const api = new DingTalkOpenApi(http, credentials)
      const path = '/v1.0/robot/oToMessages/batchSend'
      const target = { kind: 'dm', id: 'user-taint' } as const
      server.reply(
        path,
        {
          status: 403,
          headers: { 'retry-after': '0' },
          json: { code: 'QpsLimit', message: 'token-taint' }
        },
        { json: { result: [{ success: false, errorCode: 'Forbidden', message: 'group-taint' }] } },
        { status: 403, json: { code: 'forbidden', message: 'pair-code-taint' } }
      )
      await expect(api.sendMarkdown(target, 'body-taint')).rejects.toMatchObject({
        kind: 'rejected',
        status: 200
      })
      await expect(api.sendMarkdown(target, 'body-taint')).rejects.toMatchObject({
        kind: 'rejected',
        status: 403
      })
      server.reply(
        '/v1.0/gateway/connections/open',
        { status: 400, json: { code: 'invalidClientIdOrSecret' } },
        { status: 401, json: { code: 'authFailed' } }
      )
      await expect(
        openDingTalkGateway(http, credentials, new AbortController().signal, true)
      ).rejects.toMatchObject({
        kind: 'auth_error',
        status: 400
      })
      await expect(
        openDingTalkGateway(http, credentials, new AbortController().signal, true)
      ).rejects.toMatchObject({
        kind: 'auth_error',
        status: 401
      })
      expect(server.requests.filter((req) => req.path === path)).toHaveLength(3)
      const exported = diagnostics.export()
      expect(JSON.parse(exported).counters).toMatchObject({
        rate_limit: 1,
        rejected: 2,
        auth_error: 2
      })
      expect(exported).not.toContain('taint')
      expect(exported).not.toContain('token-fixture')
    } finally {
      await server.close()
    }
  })

  it('commits exactly one claim across in-process concurrency and reloads for seven days', async () => {
    let now = 1
    const directory = await mkdtemp(join(tmpdir(), 'orca-dingtalk-'))
    try {
      const path = join(directory, 'messages.json')
      const key = dingTalkReceiptKey('app', 'msg')
      const ledger = new DingTalkMessageLedger(path, () => now)
      expect(await Promise.all([ledger.claim(key), ledger.claim(key)])).toEqual([true, false])
      expect(await readFile(path, 'utf8')).not.toContain('msg')
      const restarted = new DingTalkMessageLedger(path, () => now)
      expect(await restarted.claim(key)).toBe(false)
      now += DINGTALK_MESSAGE_TTL_MS
      expect(await restarted.claim(key)).toBe(true)
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('retries flow-controlled DM recipients and refuses invalid recipients in HTTP 200', async () => {
    const server = await fakeDingTalkServer()
    try {
      const path = '/v1.0/robot/oToMessages/batchSend'
      const target = { kind: 'dm', id: 'recipient' } as const
      const api = new DingTalkOpenApi(new DingTalkHttp({ baseUrl: server.url, fetch }), credentials)
      server.reply(
        path,
        { headers: { 'retry-after': '0' }, json: { flowControlledStaffIdList: ['recipient'] } },
        { json: { invalidStaffIdList: [], processQueryKey: 'accepted' } },
        { json: { invalidStaffIdList: ['recipient'] } }
      )
      await api.sendMarkdown(target, 'retry this')
      await expect(api.sendMarkdown(target, 'cannot deliver')).rejects.toMatchObject({
        kind: 'rejected',
        status: 200
      })
      expect(server.requests.filter((request) => request.path === path)).toHaveLength(3)
    } finally {
      await server.close()
    }
  })
})
