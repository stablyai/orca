import { describe, expect, it } from 'vitest'
import { parseCookieImportSites } from '../../../../shared/browser/cookies/cookie-import-sites'
import { importValidatedCookies } from '../imports/import-validated-cookies'
import type { CookieImportSessionStore } from '../imports/cookie-import-contracts'
import type { ValidatedCookie } from '../sources/browser-cookie-validation'

function cookie(domain: string): ValidatedCookie {
  return {
    url: `https://${domain.replace(/^\./, '')}/`,
    name: 'session',
    value: domain,
    domain,
    path: '/',
    secure: true,
    httpOnly: true,
    sameSite: 'lax',
    expirationDate: undefined,
    partition: { status: 'unpartitioned' }
  }
}

describe('chosen-site cookie import', () => {
  it('names sites by registrable domain and refuses what names no single site', () => {
    expect(
      parseCookieImportSites([
        'Gist.GitHub.com',
        '.github.com',
        'foo.github.io',
        'localhost',
        '127.0.0.1',
        '[::1]'
      ])
    ).toEqual({
      ok: true,
      sites: ['127.0.0.1', '[::1]', 'foo.github.io', 'github.com', 'localhost']
    })
    expect(parseCookieImportSites(undefined)).toEqual({ ok: true, sites: undefined })
    for (const bad of [
      null,
      [],
      ['co.uk'],
      ['github.io'],
      ['*'],
      ['a*b.com'],
      ['https://github.com/x'],
      [''],
      [7]
    ]) {
      expect(parseCookieImportSites(bad).ok).toBe(false)
    }
    expect(parseCookieImportSites(['a.com', 'b.com'], 1).ok).toBe(false)
  })

  it('writes only cookies of the chosen sites', async () => {
    const written: string[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: without batch methods, importValidatedCookies only calls writeCookieIdentity and dispose.
    const store = {
      writeCookieIdentity: async (identity: { domain?: string }) => {
        written.push(identity.domain ?? '')
      },
      dispose: () => {}
    } as unknown as CookieImportSessionStore
    const source = [
      '.github.com',
      'gist.github.com',
      'evilgithub.com',
      'github.com.evil.io',
      'foo.github.io',
      '.google.com'
    ].map(cookie)

    const result = await importValidatedCookies(
      source,
      source.length,
      { partition: 'persist:test', mutationLockOwner: {}, openWriteStore: () => store },
      { sites: ['github.com'] }
    )

    expect(written.sort()).toEqual(['.github.com', 'gist.github.com'])
    expect(result.ok && result.summary).toMatchObject({
      totalCookies: 2,
      importedCookies: 2,
      skippedCookies: 0
    })
  })
})
