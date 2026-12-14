import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { FakeWeixinServer } from './__tests__/fake-weixin-server'
import { WeixinLoginSession, type WeixinLoginAccount } from './weixin-login-session'
import { WeixinProtocolClient } from './weixin-protocol-client'

describe('WeixinLoginSession', () => {
  let fake: FakeWeixinServer
  let baseUrl: string
  let confirmed: WeixinLoginAccount[]
  let current: ReturnType<WeixinLoginSession['current']>

  beforeEach(async () => {
    fake = new FakeWeixinServer()
    baseUrl = await fake.start()
    confirmed = []
    current = { state: 'idle' }
  })

  afterEach(async () => {
    await fake.close()
  })

  const session = (): WeixinLoginSession =>
    new WeixinLoginSession({
      client: new WeixinProtocolClient({ baseUrl, allowLoopbackBase: true }),
      onConfirmed: async (account) => {
        confirmed.push(account)
      },
      onStatusChange: (status) => {
        current = status
      },
      pollDelayMs: 1
    })

  async function waitFor(check: () => boolean, timeoutMs = 2000): Promise<void> {
    const start = Date.now()
    while (!check()) {
      if (Date.now() - start > timeoutMs) {
        throw new Error(`timed out; state was ${current.state}`)
      }
      await new Promise((resolve) => setTimeout(resolve, 2))
    }
  }

  it('shows the bind QR, then the confirmed account with its official base', async () => {
    fake.queueQrStatus({ status: 'scaned' })
    fake.queueQrStatus({
      status: 'confirmed',
      bot_token: 'token-1',
      ilink_bot_id: 'ilink-1',
      baseurl: 'https://ilinkai.weixin.qq.com',
      ilink_user_id: 'wxid_scan'
    })
    const started = await session()
    const login = session()
    const first = await login.start()
    expect(first.state).toBe('waiting')
    expect(first.qrContent).toContain('/qrcode/1')
    await waitFor(() => current.state === 'confirmed')
    expect(confirmed).toEqual([
      {
        ilinkBotId: 'ilink-1',
        botToken: 'token-1',
        baseUrl: 'https://ilinkai.weixin.qq.com',
        scanUserId: 'wxid_scan'
      }
    ])
    expect(started).toBeTruthy()
  })

  it('refreshes an expired QR and reports the refresh count', async () => {
    fake.queueQrStatus({ status: 'expired' })
    fake.queueQrStatus({
      status: 'confirmed',
      bot_token: 'token-2',
      ilink_bot_id: 'ilink-2',
      baseurl: 'https://ilinkai.weixin.qq.com'
    })
    const login = session()
    await login.start()
    await waitFor(() => current.state === 'confirmed')
    expect(current.refreshCount).toBe(1)
    const qrCalls = fake.recordedCalls().filter((call) => call.path.endsWith('get_bot_qrcode'))
    expect(qrCalls).toHaveLength(2)
  })

  it('stops after the refresh limit instead of scanning forever', async () => {
    fake.queueQrStatus(
      { status: 'expired' },
      { status: 'expired' },
      { status: 'expired' },
      { status: 'expired' }
    )
    const login = session()
    await login.start()
    await waitFor(() => current.state === 'expired')
    expect(current.reason).toBe('refresh_limit')
    const qrCalls = fake.recordedCalls().filter((call) => call.path.endsWith('get_bot_qrcode'))
    expect(qrCalls).toHaveLength(4)
  })

  it('sends the PIN digits only on the poll after they are asked for', async () => {
    fake.queueQrStatus({ status: 'need_verifycode' })
    fake.queueQrStatus({ status: 'scaned' })
    fake.queueQrStatus({
      status: 'confirmed',
      bot_token: 'token-3',
      ilink_bot_id: 'ilink-3',
      baseurl: 'https://ilinkai.weixin.qq.com'
    })
    const login = session()
    await login.start()
    await waitFor(() => current.state === 'need_verify_code')
    expect(login.submitVerifyCode('246810')).toBe(true)
    await waitFor(() => current.state === 'confirmed')
    const statusCalls = fake
      .recordedCalls()
      .filter((call) => call.path.endsWith('get_qrcode_status'))
    expect(statusCalls[0]!.query.verify_code).toBeUndefined()
    expect(statusCalls[1]!.query.verify_code).toBe('246810')
    expect(statusCalls[2]!.query.verify_code).toBeUndefined()
  })

  it('cancels a running scan and stops polling', async () => {
    const login = session()
    await login.start()
    const polled = () =>
      fake.recordedCalls().filter((c) => c.path.endsWith('get_qrcode_status')).length
    await waitFor(() => polled() >= 1)
    login.cancel()
    expect(login.current().state).toBe('cancelled')
    await login.settled()
    const settled = polled()
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(polled()).toBe(settled)
  })

  it('refuses a confirmed account whose base is not an official host', async () => {
    fake.queueQrStatus({
      status: 'confirmed',
      bot_token: 'token-4',
      ilink_bot_id: 'ilink-4',
      baseurl: 'https://ilinkai.weixin.qq.com.evil.test'
    })
    const login = session()
    await login.start()
    await waitFor(() => current.state === 'failed')
    expect(current.reason).toBe('qr_untrusted_host')
    expect(confirmed).toEqual([])
  })

  it('refuses an untrusted redirect host during a scan', async () => {
    fake.queueQrStatus({ status: 'scaned_but_redirect', redirect_host: 'evil.test' })
    const login = session()
    await login.start()
    await waitFor(() => current.state === 'failed')
    expect(current.reason).toBe('qr_untrusted_host')
  })
})
