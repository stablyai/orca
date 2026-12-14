import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { loopbackWeixinBaseUrl, trustedWeixinBaseUrl, WeixinApiError } from './weixin-api-types'
import { FakeWeixinServer } from './__tests__/fake-weixin-server'
import { WEIXIN_SESSION_PAUSED_RET, WeixinProtocolClient } from './weixin-protocol-client'

const TOKEN = 'fake-ilink-bot-token-0123456789'

describe('Weixin official host guard', () => {
  it('accepts only https official hosts and refuses look-alikes', () => {
    expect(trustedWeixinBaseUrl('https://ilinkai.weixin.qq.com')).toBe(
      'https://ilinkai.weixin.qq.com'
    )
    expect(trustedWeixinBaseUrl('https://ILINKAI.WEIXIN.QQ.COM:443')).toBe(
      'https://ilinkai.weixin.qq.com'
    )
    expect(trustedWeixinBaseUrl('http://ilinkai.weixin.qq.com')).toBeNull()
    expect(trustedWeixinBaseUrl('https://ilinkai.weixin.qq.com.evil.test')).toBeNull()
    expect(trustedWeixinBaseUrl('https://evil.qq.com')).toBeNull()
    expect(trustedWeixinBaseUrl('https://user:pass@ilinkai.weixin.qq.com')).toBeNull()
    expect(trustedWeixinBaseUrl('https://ilinkai.weixin.qq.com:8443')).toBeNull()
    // Loopback is a test-only seam and never official.
    expect(trustedWeixinBaseUrl('http://127.0.0.1:1234')).toBeNull()
    expect(loopbackWeixinBaseUrl('http://127.0.0.1:1234')).toBe('http://127.0.0.1:1234')
    expect(loopbackWeixinBaseUrl('http://10.0.0.2:1234')).toBeNull()
  })

  it('refuses an untrusted base before any request is made', () => {
    expect(() => new WeixinProtocolClient({ baseUrl: 'https://evil.test' })).toThrow(WeixinApiError)
    const real = new WeixinProtocolClient({ token: TOKEN })
    expect(real.forBaseUrl('https://evil.test')).toBeNull()
    expect(real.forBaseUrl('https://ilinkai.weixin.qq.com')?.baseInfo()).toEqual({
      channel_version: expect.stringMatching(/^3\./) as unknown as string,
      bot_agent: 'Orca'
    })
  })
})

describe('WeixinProtocolClient', () => {
  let fake: FakeWeixinServer
  let baseUrl: string

  beforeEach(async () => {
    fake = new FakeWeixinServer()
    baseUrl = await fake.start()
  })

  afterEach(async () => {
    await fake.close()
  })

  const client = (): WeixinProtocolClient =>
    new WeixinProtocolClient({ baseUrl, token: TOKEN, allowLoopbackBase: true })

  it('sends protocol app headers and only authenticates bot calls', async () => {
    await client().getBotQrcode()
    await client().getUpdates({ cursor: '' })
    const [qrCall, updatesCall] = fake.recordedCalls()
    expect(qrCall!.headers['ilink-app-id']).toBe('bot')
    expect(qrCall!.headers['ilink-app-clientversion']).toBe('196609')
    expect(qrCall!.headers['authorizationtype']).toBe('ilink_bot_token')
    expect(qrCall!.headers.authorization).toBeUndefined()
    expect(Buffer.from(qrCall!.headers['x-wechat-uin']!, 'base64').toString('utf8')).toMatch(
      /^\d+$/
    )
    expect(qrCall!.query.bot_type).toBe('3')
    expect(qrCall!.body).toEqual({ local_token_list: [] })
    expect(updatesCall!.headers.authorization).toBe(`Bearer ${TOKEN}`)
    expect(updatesCall!.body).toEqual({
      get_updates_buf: '',
      base_info: { channel_version: expect.any(String) as unknown as string, bot_agent: 'Orca' }
    })
  })

  it('reads the bind QR content and the confirmed credentials', async () => {
    fake.queueQrStatus({
      status: 'confirmed',
      bot_token: 'token-from-scan',
      ilink_bot_id: 'bot-42',
      baseurl: 'https://ilinkai.weixin.qq.com',
      ilink_user_id: 'wxid_scan'
    })
    const qr = await client().getBotQrcode()
    expect(qr.qrcode).toBe('fake-qrcode-1')
    expect(qr.qrcodeImageContent).toContain('liteapp.weixin.qq.com')
    const status = await client().getQrcodeStatus({ qrcode: qr.qrcode })
    expect(status.status).toBe('confirmed')
    expect(status.ilinkBotId).toBe('bot-42')
    expect(status.botToken).toBe('token-from-scan')
    expect(status.ilinkUserId).toBe('wxid_scan')
  })

  it('keeps the cursor on a timeout and reports a paused account as ret -14', async () => {
    fake.failNext('getupdates', { kind: 'json', ret: WEIXIN_SESSION_PAUSED_RET })
    await expect(client().getUpdates({ cursor: 'cursor-a' })).rejects.toMatchObject({
      kind: 'session_paused',
      ret: WEIXIN_SESSION_PAUSED_RET
    })
    const tiny = new WeixinProtocolClient({
      baseUrl,
      token: TOKEN,
      allowLoopbackBase: true,
      channelVersion: '3.0.1'
    })
    const result = await tiny.getUpdates({ cursor: 'cursor-a', timeoutMs: 5 })
    expect(result).toEqual({ messages: [], cursor: 'cursor-a' })
  })

  it('carries the inbound context token back on a text reply', async () => {
    await client().sendTextMessage({
      toUserId: 'wxid_owner',
      contextToken: 'ctx-1',
      text: 'On it'
    })
    const [call] = fake.recordedCalls()
    const msg = call!.body.msg as Record<string, unknown>
    expect(msg).toMatchObject({
      from_user_id: '',
      to_user_id: 'wxid_owner',
      message_type: 2,
      message_state: 2,
      context_token: 'ctx-1',
      item_list: [{ type: 1, text_item: { text: 'On it' } }]
    })
    expect(String(msg.client_id)).toMatch(/^orca-[a-f0-9]{16}$/)
    expect(fake.sentMessages()).toEqual([
      { toUserId: 'wxid_owner', text: 'On it', contextToken: 'ctx-1', clientId: msg.client_id }
    ])
  })

  it('fails a reply on a business return code', async () => {
    fake.failNext('sendmessage', { kind: 'json', ret: 40001, errmsg: 'context expired' })
    await expect(
      client().sendTextMessage({ toUserId: 'u', contextToken: 'c', text: 'x' })
    ).rejects.toMatchObject({ kind: 'business', ret: 40001 })
  })
})
