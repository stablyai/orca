import { describe, expect, it } from 'vitest'
import {
  FeishuQrAuth,
  type FeishuQrRegister,
  type FeishuQrRegisterOptions,
  type FeishuQrRegisterResult
} from './feishu-qr-auth'

const AUTH_URL = 'https://accounts.feishu.cn/open-apis/authen/v1/qr?code=1'
const SECRET = 'secret-value'
const RULES = {
  dmAllowlist: ['ou_owner'],
  group: { chatIds: ['oc_team'], senders: [] }
}

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

function successRegister(
  result: FeishuQrRegisterResult = {
    client_id: 'cli_0123456789abcdef',
    client_secret: SECRET,
    user_info: { tenant_brand: 'feishu' }
  }
): FeishuQrRegister {
  return async (options) => {
    options.onQRCodeReady({ url: AUTH_URL, expireIn: 300 })
    return result
  }
}

function pendingRegister(onOptions: (options: FeishuQrRegisterOptions) => void): FeishuQrRegister {
  return (options) => {
    onOptions(options)
    return new Promise<FeishuQrRegisterResult>(() => {})
  }
}

describe('FeishuQrAuth', () => {
  it('hands the credentials to connect and exposes only the session state', async () => {
    const connected: unknown[] = []
    const manager = new FeishuQrAuth({
      createSessionId: () => 'session-ok',
      register: successRegister(),
      connect: async (bot, setup) => {
        connected.push({ bot, ...setup })
      }
    })

    const begin = await manager.begin('bot-1', RULES)
    expect(begin).toEqual({
      ok: true,
      sessionId: 'session-ok',
      authUrl: AUTH_URL,
      expireIn: 300
    })
    expect(manager.status('bot-1', 'session-ok')).toEqual({ status: 'waiting' })

    await flush()
    expect(connected).toEqual([
      { bot: 'bot-1', appId: 'cli_0123456789abcdef', appSecret: SECRET, ...RULES }
    ])
    expect(manager.status('bot-1', 'session-ok')).toEqual({ status: 'connected' })
    expect(JSON.stringify(manager.status('bot-1', 'session-ok'))).not.toContain(SECRET)
    expect(JSON.stringify(begin)).not.toContain(SECRET)
  })

  it('maps access_denied, expired_token and abort to error codes', async () => {
    const cases = [
      [{ code: 'access_denied', description: 'denied' }, 'denied'],
      [{ code: 'expired_token', description: 'expired' }, 'expired'],
      [{ code: 'abort', description: 'aborted' }, 'cancelled']
    ] as const
    for (const [error, code] of cases) {
      const logs: string[] = []
      const manager = new FeishuQrAuth({
        register: async () => {
          throw error
        },
        connect: async () => {},
        log: (message) => logs.push(message)
      })
      expect(await manager.begin('bot-1')).toEqual({ ok: false, error: code })
      if (code === 'cancelled') {
        expect(logs).toEqual([])
      } else {
        expect(logs.join(' ')).toContain(code)
      }
    }
  })

  it('times out when the QR code never arrives and aborts the request', async () => {
    let signal: AbortSignal | undefined
    const manager = new FeishuQrAuth({
      qrTimeoutMs: 10,
      register: pendingRegister((options) => {
        signal = options.signal
      }),
      connect: async () => {}
    })

    expect(await manager.begin('bot-1')).toEqual({ ok: false, error: 'timeout' })
    expect(signal?.aborted).toBe(true)
  })

  it('cancels once, aborts and removes the session', async () => {
    let signal: AbortSignal | undefined
    const logs: string[] = []
    const manager = new FeishuQrAuth({
      createSessionId: () => 'session-cancel',
      register: pendingRegister((options) => {
        signal = options.signal
        options.onQRCodeReady({ url: AUTH_URL, expireIn: 60 })
      }),
      connect: async () => {},
      log: (message) => logs.push(message)
    })

    expect((await manager.begin('bot-1')).ok).toBe(true)
    expect(manager.cancel('bot-1', 'session-cancel')).toBe(true)
    expect(signal?.aborted).toBe(true)
    expect(manager.cancel('bot-1', 'session-cancel')).toBe(false)
    expect(logs.filter((message) => message.includes('cancelled'))).toHaveLength(1)
    expect(manager.status('bot-1', 'session-cancel')).toEqual({
      status: 'error',
      error: 'cancelled'
    })
  })

  it('replaces the previous session for the same bot', async () => {
    let firstSignal: AbortSignal | undefined
    let next = 0
    const manager = new FeishuQrAuth({
      createSessionId: () => `session-${++next}`,
      register: pendingRegister((options) => {
        if (next === 1) {
          firstSignal = options.signal
        }
        options.onQRCodeReady({ url: AUTH_URL, expireIn: 60 })
      }),
      connect: async () => {}
    })

    const first = manager.begin('bot-1')
    expect((await first).ok).toBe(true)
    expect(firstSignal?.aborted).toBe(false)
    const second = await manager.begin('bot-1')
    expect(second).toMatchObject({ ok: true, sessionId: 'session-2' })
    expect(firstSignal?.aborted).toBe(true)
    expect(manager.status('bot-1', 'session-1')).toEqual({
      status: 'error',
      error: 'cancelled'
    })
  })

  it('keeps one authorization session across bots', async () => {
    let firstSignal: AbortSignal | undefined
    let next = 0
    const manager = new FeishuQrAuth({
      createSessionId: () => `session-${++next}`,
      register: pendingRegister((options) => {
        if (next === 1) {
          firstSignal = options.signal
        }
        options.onQRCodeReady({ url: AUTH_URL, expireIn: 60 })
      }),
      connect: async () => {}
    })

    expect((await manager.begin('bot-1')).ok).toBe(true)
    expect((await manager.begin('bot-2')).ok).toBe(true)
    expect(firstSignal?.aborted).toBe(true)
    expect(manager.status('bot-1', 'session-1')).toEqual({
      status: 'error',
      error: 'cancelled'
    })
    expect(manager.status('bot-2', 'session-2')).toEqual({ status: 'waiting' })
  })

  it('accepts the official launcher page for Feishu and Lark', async () => {
    for (const url of [
      'https://open.feishu.cn/page/launcher?user_code=FAKE-CODE&from=sdk&source=node-sdk%2Forca',
      'https://open.larksuite.com/page/launcher?user_code=FAKE-CODE&from=sdk'
    ]) {
      const manager = new FeishuQrAuth({
        createSessionId: () => 'session-launcher',
        register: pendingRegister((options) => {
          options.onQRCodeReady({ url, expireIn: 60 })
        }),
        connect: async () => {}
      })

      expect(await manager.begin('bot-1')).toEqual({
        ok: true,
        sessionId: 'session-launcher',
        authUrl: url,
        expireIn: 60
      })
      expect(manager.cancel('bot-1', 'session-launcher')).toBe(true)
    }
  })

  it('rejects an authorization URL outside the Feishu domains', async () => {
    for (const url of [
      'http://accounts.feishu.cn/open-apis/authen/v1/qr',
      'https://accounts.feishu.cn.example.test/open-apis/authen/v1/qr',
      'https://example.test/open-apis/authen/v1/qr',
      'http://open.feishu.cn/page/launcher',
      'https://open.feishu.cn.evil.test/page/launcher',
      'https://pass@open.feishu.cn/page/launcher',
      'https://open.feishu.cn/page/launcher/extra',
      'https://open.larksuite.com/page/other'
    ]) {
      let signal: AbortSignal | undefined
      const manager = new FeishuQrAuth({
        register: pendingRegister((options) => {
          signal = options.signal
          options.onQRCodeReady({ url, expireIn: 60 })
        }),
        connect: async () => {}
      })

      expect(await manager.begin('bot-1')).toEqual({ ok: false, error: 'unknown' })
      expect(signal?.aborted).toBe(true)
    }
  })

  it('maps TLS trust failures from the error code and message', async () => {
    for (const error of [
      { code: 'SELF_SIGNED_CERT_IN_CHAIN', description: 'x' },
      new Error('self signed certificate in certificate chain'),
      new Error('unable to get local issuer certificate')
    ]) {
      const manager = new FeishuQrAuth({
        register: async () => {
          throw error
        },
        connect: async () => {}
      })
      expect(await manager.begin('bot-1')).toEqual({ ok: false, error: 'tls' })
    }
  })

  it('rejects a Lark tenant without connecting', async () => {
    let connected = 0
    const manager = new FeishuQrAuth({
      createSessionId: () => 'session-lark',
      register: successRegister({
        client_id: 'cli_0123456789abcdef',
        client_secret: SECRET,
        user_info: { tenant_brand: 'lark' }
      }),
      connect: async () => {
        connected += 1
      }
    })

    expect((await manager.begin('bot-1')).ok).toBe(true)
    await flush()
    expect(connected).toBe(0)
    expect(manager.status('bot-1', 'session-lark')).toEqual({
      status: 'error',
      error: 'lark'
    })
  })

  it('aborts the signal given to connect when the session is cancelled', async () => {
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    let signal: AbortSignal | undefined
    const manager = new FeishuQrAuth({
      createSessionId: () => 'session-save-cancel',
      register: successRegister(),
      connect: async (_bot, _setup, next) => {
        signal = next
        entered.resolve()
        await release.promise
      }
    })

    expect((await manager.begin('bot-1')).ok).toBe(true)
    await entered.promise
    expect(signal?.aborted).toBe(false)
    manager.cancel('bot-1', 'session-save-cancel')
    expect(signal?.aborted).toBe(true)
    release.resolve()
    await flush()
    expect(manager.status('bot-1', 'session-save-cancel')).toEqual({
      status: 'error',
      error: 'cancelled'
    })
  })

  it('reports save-failed when connect throws and never logs the secret', async () => {
    const logs: string[] = []
    const manager = new FeishuQrAuth({
      createSessionId: () => 'session-save',
      register: successRegister(),
      connect: async () => {
        throw new Error(`keychain unavailable ${SECRET}`)
      },
      log: (message) => logs.push(message)
    })

    expect((await manager.begin('bot-1')).ok).toBe(true)
    await flush()
    expect(manager.status('bot-1', 'session-save')).toEqual({
      status: 'error',
      error: 'save-failed',
      appId: 'cli_0123456789abcdef'
    })
    expect(logs.join(' ')).not.toContain(SECRET)
  })

  it('keeps a connected session status when another bot begins', async () => {
    let registrations = 0
    let next = 0
    const manager = new FeishuQrAuth({
      createSessionId: () => `session-${++next}`,
      register: (options) => {
        registrations += 1
        options.onQRCodeReady({ url: AUTH_URL, expireIn: 60 })
        return registrations === 1
          ? Promise.resolve({
              client_id: 'cli_0123456789abcdef',
              client_secret: SECRET,
              user_info: { tenant_brand: 'feishu' }
            })
          : new Promise<FeishuQrRegisterResult>(() => {})
      },
      connect: async () => {}
    })

    expect((await manager.begin('bot-1')).ok).toBe(true)
    await flush()
    expect(manager.status('bot-1', 'session-1')).toEqual({ status: 'connected' })

    expect((await manager.begin('bot-2')).ok).toBe(true)
    expect(manager.status('bot-1', 'session-1')).toEqual({ status: 'connected' })
    expect(manager.status('bot-2', 'session-2')).toEqual({ status: 'waiting' })
  })

  it('keeps a failed session status when another bot begins', async () => {
    let registrations = 0
    let next = 0
    const manager = new FeishuQrAuth({
      createSessionId: () => `session-${++next}`,
      register: (options) => {
        registrations += 1
        if (registrations === 1) {
          return Promise.reject({ code: 'access_denied', description: 'denied' })
        }
        options.onQRCodeReady({ url: AUTH_URL, expireIn: 60 })
        return new Promise<FeishuQrRegisterResult>(() => {})
      },
      connect: async () => {}
    })

    expect(await manager.begin('bot-1')).toEqual({ ok: false, error: 'denied' })
    expect((await manager.begin('bot-2')).ok).toBe(true)
    expect(manager.status('bot-1', 'session-1')).toEqual({ status: 'error', error: 'denied' })
    expect(manager.status('bot-2', 'session-2')).toEqual({ status: 'waiting' })
  })
})
