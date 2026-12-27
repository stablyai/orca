import { describe, expect, it } from 'vitest'
import { getCookiesForUrl } from './browser-cookie-get-by-url'
import type { CdpCommandSender } from '../cdp/debugger/cdp-command-sender'

function senderWith(
  reply: unknown,
  sent: { method?: string; params?: unknown } = {}
): CdpCommandSender {
  const send: CdpCommandSender = async (method, params) => {
    sent.method = method
    sent.params = params
    return reply
  }
  return send
}

describe('getCookiesForUrl', () => {
  it('queries Network.getCookies for the URL and maps CDP fields', async () => {
    const sent: { method?: string; params?: unknown } = {}
    const send = senderWith(
      {
        cookies: [
          {
            name: 'sid',
            value: 's3cret',
            domain: '.example.com',
            path: '/',
            expires: 1900000000,
            httpOnly: true,
            secure: true,
            session: false,
            sameSite: 'Lax'
          },
          {
            name: 'theme',
            value: 'dark',
            domain: 'app.example.com',
            path: '/app',
            session: true,
            httpOnly: false,
            secure: false
          }
        ]
      },
      sent
    )
    const result = await getCookiesForUrl(send, 'http://app.example.com:8080/app?x=1')
    expect(sent.method).toBe('Network.getCookies')
    expect(sent.params).toEqual({ urls: ['http://app.example.com:8080/app?x=1'] })
    expect(result.cookies).toEqual([
      {
        name: 'sid',
        value: 's3cret',
        domain: '.example.com',
        path: '/',
        expires: 1900000000,
        httpOnly: true,
        secure: true,
        sameSite: 'Lax'
      },
      {
        name: 'theme',
        value: 'dark',
        domain: 'app.example.com',
        path: '/app',
        expires: 0,
        httpOnly: false,
        secure: false,
        sameSite: 'unspecified'
      }
    ])
  })

  it('rejects a URL with no cookie host', async () => {
    const send = senderWith({ cookies: [] })
    await expect(getCookiesForUrl(send, 'not-a-url')).rejects.toThrow('Invalid cookie URL')
    await expect(getCookiesForUrl(send, 'file:///tmp/x')).rejects.toThrow('Invalid cookie URL')
  })
})
