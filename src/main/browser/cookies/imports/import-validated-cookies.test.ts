import { expect, it, vi } from 'vitest'
import type { ValidatedCookie } from '../sources/browser-cookie-validation'
import type { CookieClearIdentity } from '../storage/cookie-store-contracts'
import type { CookieImportSessionStore } from './cookie-import-contracts'

vi.mock('../browser-cookie-import-diagnostics', () => ({ diag: () => {} }))

const { importValidatedCookies } = await import('./import-validated-cookies')

function cookie(name: string, value: string): ValidatedCookie {
  return {
    url: 'https://example.com/',
    name,
    value,
    domain: 'example.com',
    path: '/',
    secure: true,
    httpOnly: false,
    sameSite: 'lax',
    expirationDate: undefined,
    partition: { status: 'unpartitioned' }
  }
}

it('writes values Chromium accepts unchanged and counts the pairs it refuses', async () => {
  const written: CookieClearIdentity[] = []
  const store: Pick<CookieImportSessionStore, 'writeCookieIdentity' | 'dispose'> = {
    writeCookieIdentity: async (identity) => {
      written.push(identity)
    },
    dispose: () => {}
  }
  const input = [
    cookie('prefs', 'name=José|city=Zürich'),
    cookie('lang', '中文'),
    cookie('', 'nameless'),
    cookie('full', 'x'.repeat(4092)),
    cookie('ctl', 'a\u0001b'),
    cookie('semi', 'a;b'),
    cookie('na=me', 'v'),
    cookie('padded ', 'v'),
    cookie('padded', 'v '),
    cookie('over', 'é'.repeat(2047)),
    cookie('', '__Host-x')
  ]

  const result = await importValidatedCookies(input, input.length, {
    partition: 'persist:test',
    mutationLockOwner: {},
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: without the batch methods the import writes one cookie at a time through writeCookieIdentity.
    openWriteStore: () => store as CookieImportSessionStore
  })

  expect(written.map((identity) => [identity.name, identity.value.length])).toEqual([
    ['prefs', 21],
    ['lang', 2],
    ['', 8],
    ['full', 4092]
  ])
  expect(written[0].value).toBe('name=José|city=Zürich')
  expect(result).toMatchObject({
    ok: true,
    summary: { totalCookies: 11, importedCookies: 4, skippedCookies: 7, writeRejectedCookies: 7 }
  })
})
