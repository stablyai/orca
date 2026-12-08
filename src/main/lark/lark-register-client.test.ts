import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { LARK_GROUP_MSG_SCOPE } from '../../shared/connector-bot-lark-contract'
import { beginLarkRegistration, pollLarkRegistration } from './lark-register-client'

type FormHandler = (params: URLSearchParams, res: ServerResponse) => void

async function startRegistrationServer(handler: FormHandler): Promise<{
  baseUrl: string
  close: () => Promise<void>
}> {
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf-8')
      handler(new URLSearchParams(body), res)
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('Expected TCP address')
  }
  const { port } = address satisfies AddressInfo
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())))
  }
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(payload))
}

describe('lark-register-client', () => {
  const closers: (() => Promise<void>)[] = []

  afterEach(async () => {
    for (const close of closers.splice(0)) {
      await close()
    }
  })

  it('sends minimal addons with im:message.group_msg, create_only, and app_preset without avatar', async () => {
    const beginCalls: URLSearchParams[] = []
    let pollCount = 0

    const server = await startRegistrationServer((params, res) => {
      const action = params.get('action')
      if (action === 'init') {
        sendJson(res, 200, { supported_auth_methods: ['client_secret'] })
        return
      }
      if (action === 'begin') {
        beginCalls.push(params)
        sendJson(res, 200, {
          device_code: 'dev_code_1',
          verification_uri_complete: 'https://accounts.larksuite.com/qr/dev_code_1',
          interval: 5,
          expires_in: 600
        })
        return
      }
      if (action === 'poll') {
        pollCount += 1
        if (pollCount === 1) {
          sendJson(res, 400, { error: 'authorization_pending' })
          return
        }
        if (pollCount === 2) {
          sendJson(res, 400, { error: 'slow_down' })
          return
        }
        sendJson(res, 200, {
          client_id: 'cli_testapp00000010',
          client_secret: 'sec_created_10',
          user_info: { open_id: 'ou_owner_10', tenant_brand: 'lark' }
        })
        return
      }
      sendJson(res, 400, { error: 'unknown_action' })
    })
    closers.push(server.close)

    const options = { accountsBaseUrlByRegion: { lark: server.baseUrl }, now: () => 1_000 }
    const session = await beginLarkRegistration(
      { region: 'lark', botName: 'Scout', botDesc: 'Ask Scout from Lark.' },
      options
    )
    expect(session).toEqual({
      deviceCode: 'dev_code_1',
      verificationUriComplete: 'https://accounts.larksuite.com/qr/dev_code_1',
      intervalSec: 5,
      expiresAt: 601_000,
      region: 'lark'
    })

    const seenBeginParams = beginCalls[0]
    expect(seenBeginParams?.get('create_only')).toBe('true')
    expect(seenBeginParams?.get('archetype')).toBe('PersonalAgent')
    const appPreset: unknown = JSON.parse(seenBeginParams?.get('app_preset') ?? '{}')
    expect(appPreset).toEqual({ name: 'Scout', desc: 'Ask Scout from Lark.' })
    const addons: unknown = JSON.parse(seenBeginParams?.get('addons') ?? '{}')
    expect(addons).toMatchObject({
      preset: false,
      callbacks: { items: ['card.action.trigger'] }
    })
    expect(JSON.stringify(addons)).toContain(LARK_GROUP_MSG_SCOPE)

    expect(await pollLarkRegistration(session, options)).toEqual({
      status: 'pending',
      region: 'lark',
      nextIntervalSec: 5
    })
    expect(await pollLarkRegistration(session, options)).toEqual({
      status: 'pending',
      region: 'lark',
      nextIntervalSec: 10
    })
    expect(await pollLarkRegistration(session, options)).toEqual({
      status: 'completed',
      clientId: 'cli_testapp00000010',
      clientSecret: 'sec_created_10',
      region: 'lark',
      ownerOpenId: 'ou_owner_10'
    })
  })

  it('handles symmetric feishu -> lark and lark -> feishu tenant_brand switches and expiry', async () => {
    const feishuServer = await startRegistrationServer((params, res) => {
      const action = params.get('action')
      if (action === 'init') {
        sendJson(res, 200, {})
        return
      }
      if (action === 'begin') {
        sendJson(res, 200, {
          device_code: 'dev_f2l',
          verification_uri_complete: 'https://accounts.feishu.cn/qr/dev_f2l',
          interval: 3,
          expires_in: 600
        })
        return
      }
      if (params.get('device_code') === 'dev_f2l') {
        sendJson(res, 200, {
          error: 'authorization_pending',
          user_info: { tenant_brand: 'lark' }
        })
        return
      }
      sendJson(res, 200, {
        client_id: 'cli_testfeishu_2',
        client_secret: 'sec_feishu_2',
        user_info: { open_id: 'ou_cn_owner', tenant_brand: 'feishu' }
      })
    })
    closers.push(feishuServer.close)

    const larkServer = await startRegistrationServer((params, res) => {
      const action = params.get('action')
      if (action === 'init') {
        sendJson(res, 200, {})
        return
      }
      if (action === 'begin') {
        sendJson(res, 200, {
          device_code: 'dev_l2f',
          verification_uri_complete: 'https://accounts.larksuite.com/qr/dev_l2f',
          interval: 3,
          expires_in: 600
        })
        return
      }
      if (params.get('device_code') === 'dev_l2f') {
        sendJson(res, 200, {
          error: 'authorization_pending',
          user_info: { tenant_brand: 'feishu' }
        })
        return
      }
      sendJson(res, 200, {
        client_id: 'cli_testlark_1',
        client_secret: 'sec_lark_1',
        user_info: { open_id: 'ou_intl_owner', tenant_brand: 'lark' }
      })
    })
    closers.push(larkServer.close)

    const options = {
      accountsBaseUrlByRegion: { feishu: feishuServer.baseUrl, lark: larkServer.baseUrl },
      now: () => 5_000
    }

    // Feishu -> Lark switch
    const f2l = await beginLarkRegistration({ region: 'feishu', botName: 'Scout' }, options)
    const switches: string[] = []
    const switched1 = await pollLarkRegistration(f2l, {
      ...options,
      onStatusChange: (status, nextRegion) => switches.push(`${status}:${nextRegion}`)
    })
    expect(switched1).toEqual({ status: 'domain_switched', region: 'lark', nextIntervalSec: 3 })
    expect(switches).toEqual(['domain_switched:lark'])

    const completed1 = await pollLarkRegistration({ ...f2l, region: 'lark' }, options)
    expect(completed1).toEqual({
      status: 'completed',
      clientId: 'cli_testlark_1',
      clientSecret: 'sec_lark_1',
      region: 'lark',
      ownerOpenId: 'ou_intl_owner'
    })

    // Lark -> Feishu switch
    const l2f = await beginLarkRegistration({ region: 'lark', botName: 'Pip' }, options)
    const switched2 = await pollLarkRegistration(l2f, {
      ...options,
      onStatusChange: (status, nextRegion) => switches.push(`${status}:${nextRegion}`)
    })
    expect(switched2).toEqual({ status: 'domain_switched', region: 'feishu', nextIntervalSec: 3 })
    expect(switches).toEqual(['domain_switched:lark', 'domain_switched:feishu'])

    const completed2 = await pollLarkRegistration({ ...l2f, region: 'feishu' }, options)
    expect(completed2).toEqual({
      status: 'completed',
      clientId: 'cli_testfeishu_2',
      clientSecret: 'sec_feishu_2',
      region: 'feishu',
      ownerOpenId: 'ou_cn_owner'
    })

    // Expired session
    const expired = await pollLarkRegistration(f2l, { ...options, now: () => f2l.expiresAt + 1 })
    expect(expired).toEqual({ status: 'expired' })
  })
})
