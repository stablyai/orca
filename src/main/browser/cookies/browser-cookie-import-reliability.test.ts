import { describe, expect, it } from 'vitest'
import type { CdpCookie } from './browser-cdp-cookie'
import { CookieSessionFatalError } from './browser-cookie-debugger-session'
import {
  importedCookieIdentity,
  writeImportedCookies,
  type SourceCookieToWrite
} from './browser-cookie-import-write'
import { decodeCookieValueBytes } from './sources/browser-cookie-decryption'
import type { CookieClearIdentity } from './storage/cookie-store-contracts'

function makeCookie(
  name: string,
  overrides: Partial<SourceCookieToWrite> = {}
): SourceCookieToWrite {
  return {
    url: 'https://example.com/',
    name,
    value: 'val',
    domain: '.example.com',
    path: '/',
    secure: true,
    httpOnly: true,
    sameSite: 'lax',
    expirationDate: undefined,
    partition: { status: 'unpartitioned' },
    ...overrides
  }
}

function toCdpCookie(identity: CookieClearIdentity): CdpCookie {
  return {
    name: identity.name,
    value: identity.value,
    domain: identity.hostOnly ? identity.domain?.replace(/^\./, '') : identity.domain,
    path: identity.path ?? '/',
    secure: identity.secure,
    httpOnly: identity.httpOnly,
    session: identity.expirationDate === undefined,
    ...(identity.partitionKey ? { partitionKey: identity.partitionKey } : {})
  }
}

describe('cookie import reliability invariants', () => {
  it('downgrades legacy SameSite=None without Secure to unspecified across all sources', () => {
    const insecureNone = importedCookieIdentity(
      makeCookie('legacy', { secure: false, sameSite: 'no_restriction' }),
      undefined
    )
    expect(insecureNone.sameSite).toBe('unspecified')

    const secureNone = importedCookieIdentity(
      makeCookie('modern', { secure: true, sameSite: 'no_restriction' }),
      undefined
    )
    expect(secureNone.sameSite).toBe('no_restriction')
  })

  it('decodes valid UTF-8 cookie bytes without double-encoding and falls back to latin1 for raw octets', () => {
    expect(decodeCookieValueBytes(Buffer.from('café-日本語', 'utf8'))).toBe('café-日本語')
    expect(decodeCookieValueBytes(Buffer.from([0xff, 0xfe, 0x41]))).toBe('\u00ff\u00feA')
  })

  it('verifies batch writes against the jar and re-checks cookies Chromium silently dropped', async () => {
    const stored: CdpCookie[] = []
    const cookies = [makeCookie('kept-1'), makeCookie('silently-dropped'), makeCookie('kept-2')]
    const phase = await writeImportedCookies(
      {
        writeCookieIdentities: async (identities) => {
          // Model Network.setCookies resolving {} while omitting a store-rejected cookie.
          for (const id of identities) {
            if (id.name !== 'silently-dropped') {
              stored.push(toCdpCookie(id))
            }
          }
        },
        readAllCdpCookies: async () => stored,
        writeCookieIdentity: async (identity) => {
          if (identity.name === 'silently-dropped') {
            throw new Error('Could not import cookie silently-dropped')
          }
          stored.push(toCdpCookie(identity))
        }
      },
      cookies,
      { log: () => {} }
    )

    expect(phase.importedCount).toBe(2)
    expect(phase.writeRejected).toBe(1)
  })

  it('falls back per cookie when a batch rejects atomically and throws on fatal session errors', async () => {
    const stored: CdpCookie[] = []
    const phase = await writeImportedCookies(
      {
        writeCookieIdentities: async () => {
          throw new Error('Invalid cookie fields')
        },
        readAllCdpCookies: async () => stored,
        writeCookieIdentity: async (identity) => {
          if (identity.name === 'bad') {
            throw new Error('Sanitizing cookie failed')
          }
          stored.push(toCdpCookie(identity))
        }
      },
      [makeCookie('ok'), makeCookie('bad')],
      { log: () => {} }
    )
    expect(phase.importedCount).toBe(1)
    expect(phase.writeRejected).toBe(1)

    await expect(
      writeImportedCookies(
        {
          writeCookieIdentities: async () => {
            throw new CookieSessionFatalError('Cookie clear store was disposed')
          },
          readAllCdpCookies: async () => [],
          writeCookieIdentity: async () => {}
        },
        [makeCookie('a')],
        { log: () => {} }
      )
    ).rejects.toBeInstanceOf(CookieSessionFatalError)
  })
})
