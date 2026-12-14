import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { gunzipSync } from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setMainHttpClient } from '../network/http-client'
import {
  LARK_BASE_TENANT_SCOPES,
  LARK_CALLBACKS,
  LARK_GROUP_MSG_SCOPE,
  LARK_GROUP_READ_TENANT_SCOPES,
  LARK_TENANT_EVENTS,
  type LarkGroupMode
} from '../../shared/connector-bot-lark-contract'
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
    setMainHttpClient(null)
    vi.restoreAllMocks()
    for (const close of closers.splice(0)) {
      await close()
    }
  })

  it('matches @larksuiteoapi/node-sdk begin body, URL params/addons encoding, and sanitized logging', async () => {
    const beginCalls: URLSearchParams[] = []
    let pollCount = 0
    const infoLogs: unknown[][] = []
    vi.spyOn(console, 'info').mockImplementation((...args: unknown[]) => {
      infoLogs.push(args)
    })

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
          user_code: 'ABCD-EFGH',
          verification_uri: 'https://open.larksuite.com/page/launcher',
          verification_uri_complete: 'https://open.larksuite.com/page/launcher?user_code=ABCD-EFGH',
          interval: 5,
          expires_in: 3600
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
    expect(session.deviceCode).toBe('dev_code_1')
    expect(session.intervalSec).toBe(5)
    expect(session.expiresAt).toBe(3_601_000)
    expect(session.region).toBe('lark')

    // Begin POST body must contain only the 4 SDK fields (no create_only/app_preset/addons).
    const seenBeginParams = beginCalls[0]
    expect(Object.fromEntries(seenBeginParams?.entries() ?? [])).toEqual({
      action: 'begin',
      archetype: 'PersonalAgent',
      auth_method: 'client_secret',
      request_user_info: 'open_id'
    })

    // Decorated verification_uri_complete must match @larksuiteoapi/node-sdk registerApp().
    const qrUrl = new URL(session.verificationUriComplete)
    expect(`${qrUrl.origin}${qrUrl.pathname}`).toBe('https://open.larksuite.com/page/launcher')
    expect(qrUrl.searchParams.get('user_code')).toBe('ABCD-EFGH')
    expect(qrUrl.searchParams.get('from')).toBe('sdk')
    expect(qrUrl.searchParams.get('source')).toBe('node-sdk/orca')
    expect(qrUrl.searchParams.get('tp')).toBe('sdk')
    expect(qrUrl.searchParams.get('name')).toBe('Scout')
    expect(qrUrl.searchParams.get('desc')).toBe('Ask Scout from Lark.')
    expect(qrUrl.searchParams.get('createOnly')).toBe('true')
    expect(qrUrl.searchParams.get('avatar')).toBeNull()

    const rawAddons = qrUrl.searchParams.get('addons') ?? ''
    expect(rawAddons).toMatch(/^[A-Za-z0-9_-]+$/)
    const base64 = rawAddons.replace(/-/g, '+').replace(/_/g, '/')
    const decodedAddons: unknown = JSON.parse(
      gunzipSync(Buffer.from(base64, 'base64')).toString('utf8')
    )
    expect(decodedAddons).toEqual({
      preset: false,
      scopes: { tenant: [...LARK_GROUP_READ_TENANT_SCOPES] },
      events: { items: { tenant: [...LARK_TENANT_EVENTS] } },
      callbacks: { items: [...LARK_CALLBACKS] }
    })
    expect(JSON.stringify(decodedAddons)).toContain(LARK_GROUP_MSG_SCOPE)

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

    // Sanitized logs record region/status/expires_in and never leak codes or secrets.
    expect(infoLogs).toContainEqual([
      '[lark] startQr',
      { region: 'lark', status: 'ok', expires_in: 3600, interval: 5 }
    ])
    expect(infoLogs).toContainEqual(['[lark] pollQr', { region: 'lark', status: 'completed' }])
    const serializedLogs = JSON.stringify(infoLogs)
    expect(serializedLogs).not.toContain('ABCD-EFGH')
    expect(serializedLogs).not.toContain('dev_code_1')
    expect(serializedLogs).not.toContain('sec_created_10')
  })

  it('requests im:message.group_msg in the QR addons only for the group-read mode', async () => {
    const server = await startRegistrationServer((params, res) => {
      if (params.get('action') === 'begin') {
        sendJson(res, 200, {
          device_code: 'dev_code_2',
          verification_uri_complete:
            'https://accounts.feishu.cn/oauth/v1/app/registration?code=QR2',
          interval: 5,
          expires_in: 600
        })
        return
      }
      sendJson(res, 200, { supported_auth_methods: ['client_secret'] })
    })
    closers.push(server.close)
    const options = { accountsBaseUrlByRegion: { feishu: server.baseUrl }, now: () => 1_000 }
    const requestedScopes = async (groupMode?: LarkGroupMode): Promise<unknown[]> => {
      const session = await beginLarkRegistration(
        { region: 'feishu', botName: 'Scout', ...(groupMode ? { groupMode } : {}) },
        options
      )
      const raw = new URL(session.verificationUriComplete).searchParams.get('addons') ?? ''
      const base64 = raw.replace(/-/g, '+').replace(/_/g, '/')
      const addons: { scopes: { tenant: unknown[] } } = JSON.parse(
        gunzipSync(Buffer.from(base64, 'base64')).toString('utf8')
      )
      return addons.scopes.tenant
    }

    const mentionOnly = await requestedScopes('mention_only')
    expect(mentionOnly).toEqual([...LARK_BASE_TENANT_SCOPES])
    expect(mentionOnly).not.toContain(LARK_GROUP_MSG_SCOPE)

    const groupRead = await requestedScopes('all_group_messages')
    expect(groupRead).toEqual([...LARK_GROUP_READ_TENANT_SCOPES])
    expect(groupRead).toContain(LARK_GROUP_MSG_SCOPE)

    // Apps saved before the mode pick existed still ask for group read.
    expect(await requestedScopes()).toEqual([...LARK_GROUP_READ_TENANT_SCOPES])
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

  it('keeps the user code without a complete URI and stops on a terminal error even across brands', async () => {
    const server = await startRegistrationServer((params, res) => {
      const action = params.get('action')
      if (action === 'begin') {
        sendJson(res, 200, {
          device_code: 'dev_uc',
          user_code: 'ABCD-EFGH',
          verification_uri: 'https://accounts.feishu.cn/verify'
        })
        return
      }
      if (action === 'poll') {
        sendJson(res, 400, { error: 'access_denied', user_info: { tenant_brand: 'lark' } })
        return
      }
      sendJson(res, 200, {})
    })
    closers.push(server.close)
    const options = { accountsBaseUrlByRegion: { feishu: server.baseUrl, lark: server.baseUrl } }
    const session = await beginLarkRegistration({ region: 'feishu', botName: 'Scout' }, options)
    expect(new URL(session.verificationUriComplete).searchParams.get('user_code')).toBe('ABCD-EFGH')
    expect(await pollLarkRegistration(session, options)).toMatchObject({ status: 'denied' })
  })

  it('routes default registration calls through the proxy-aware main HTTP client', async () => {
    const actions: (string | null)[] = []
    setMainHttpClient({
      proxySession: () => null,
      fetch: async (_url, init) => {
        const action = new URLSearchParams(String(init?.body)).get('action')
        actions.push(action)
        const body =
          action === 'init'
            ? { supported_auth_methods: ['client_secret'] }
            : {
                device_code: 'dev_proxy_1',
                verification_uri_complete: 'https://accounts.larksuite.com/verify?user_code=PROXY',
                interval: 5,
                expires_in: 600
              }
        return new Response(JSON.stringify(body), { status: 200 })
      }
    })

    const session = await beginLarkRegistration(
      { region: 'lark', botName: 'ProxyBot' },
      { accountsBaseUrlByRegion: { lark: 'https://lark-accounts.invalid' }, now: () => 1_000 }
    )
    expect(session.deviceCode).toBe('dev_proxy_1')
    expect(actions).toEqual(['init', 'begin'])
  })
})
