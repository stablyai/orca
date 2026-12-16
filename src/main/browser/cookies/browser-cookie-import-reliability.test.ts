import { describe, expect, it } from 'vitest'
import type { CookieImportChanges } from './refresh/cookie-import-fingerprints'
import type { CdpCookie } from './browser-cdp-cookie'
import { CookieSessionFatalError } from './browser-cookie-debugger-session'
import {
  importedCookieIdentity,
  writeImportedCookies,
  type SourceCookieToWrite
} from './browser-cookie-import-write'
import { scanChromiumCookieRows, type ChromiumRowScanContext } from './chromium/scan-source-rows'
import { decodeCookieValueBytes } from './sources/browser-cookie-decryption'
import type { CdpCookieSlot, CookieClearIdentity } from './storage/cookie-store-contracts'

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

  it('counts only batch writes that were verified against the jar', async () => {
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

  it.each(['resolved', 'rejected'])(
    'leaves page deletions and rotations alone after a %s batch',
    async (outcome) => {
      const jar = new Map([
        ['sid', 'previous'],
        ['token', 'previous']
      ])
      const phase = await writeImportedCookies(
        {
          readAllCdpCookies: async () =>
            [...jar].map(([name, value]) => ({
              name,
              value,
              domain: '.example.com',
              path: '/'
            })),
          writeCookieIdentities: async () => {
            jar.delete('sid')
            jar.set('token', 'rotated')
            if (outcome === 'rejected') {
              throw new Error('Rejected batch')
            }
          },
          writeCookieIdentity: async ({ name, value }) => {
            jar.set(name, value)
          }
        },
        [makeCookie('sid'), makeCookie('token')],
        { log: () => {} }
      )
      expect([...jar]).toEqual([['token', 'rotated']])
      expect(phase).toMatchObject({
        importedCount: 0,
        writeRejected: outcome === 'resolved' ? 2 : 0,
        concurrentChanges: outcome === 'rejected' ? 2 : 0
      })
    }
  )

  it('preserves a rotation and a sign-out while a single write holds up the remaining writes', async () => {
    const jar = new Map([
      ['pending-single', 'old'],
      ['pending-batch', 'old']
    ])
    const write = ({ name, value }: CookieClearIdentity): void => {
      jar.set(name, value)
      if (name === 'first') {
        jar.set('pending-single', 'rotated')
        jar.delete('pending-batch')
      }
    }
    const phase = await writeImportedCookies(
      {
        readAllCdpCookies: async () =>
          [...jar].map(([name, value]) => ({ name, value, domain: '.example.com', path: '/' })),
        writeCookieIdentity: async (identity) => write(identity),
        writeCookieIdentities: async (identities) => identities.forEach(write)
      },
      ['first', 'first', 'pending-single', 'pending-single', 'pending-batch', 'other'].map((name) =>
        makeCookie(name)
      ),
      { log: () => {} }
    )
    expect(Object.fromEntries(jar)).toEqual({
      first: 'val',
      'pending-single': 'rotated',
      other: 'val'
    })
    expect(phase).toMatchObject({
      importedCount: 2,
      writeRejected: 0,
      concurrentChanges: 2,
      slotCollisions: 2
    })
  })

  it.each(['/a/../', '/a/%2e%2E/', '/a\\..\\'])(
    'guards the root slot when %s targets it',
    async (path) => {
      const login = { name: 'sid', domain: '.example.com', path: '/', value: 'old' }
      const phase = await writeImportedCookies(
        {
          readAllCdpCookies: async () => {
            const snapshot = [{ ...login }]
            login.value = 'rotated'
            return snapshot
          },
          writeCookieIdentity: async ({ value }) => {
            login.value = value
          }
        },
        [makeCookie('sid', { path })],
        { log: () => {} }
      )
      expect(login.value).toBe('rotated')
      expect(phase).toMatchObject({ importedCount: 0, concurrentChanges: 1, writeRejected: 0 })
    }
  )

  it('tries the last row first across equivalent paths and falls back at the same slot', async () => {
    const jar = new Map<string, CdpCookie>()
    const write = (identity: CookieClearIdentity): void => {
      if (identity.value === 'invalid') {
        throw new Error('rejected')
      }
      jar.set(identity.name, { ...toCdpCookie(identity), path: '/a%20b' })
    }
    const phase = await writeImportedCookies(
      {
        readAllCdpCookies: async () => [...jar.values()],
        writeCookieIdentities: async (rows) => rows.forEach(write),
        writeCookieIdentity: async (row) => write(row)
      },
      [
        makeCookie('sid', { path: '/a b', value: 'old' }),
        makeCookie('sid', { path: '/a%20b', value: 'new' }),
        makeCookie('token', { path: '/a%20b', value: 'fallback' }),
        makeCookie('token', { path: '/a b', value: 'invalid' })
      ],
      { log: () => {} }
    )
    expect(jar.get('sid')?.value).toBe('new')
    expect(jar.get('token')?.value).toBe('fallback')
    expect(phase).toMatchObject({
      importedCount: 2,
      slotCollisions: 1,
      writeRejected: 1,
      concurrentChanges: 0
    })
  })

  it.each(['/second', '/'])(
    'preserves the next shadow if the login at %s rotates during deletion',
    async (rotatingPath) => {
      const jar = new Map([
        ['/first', 'old'],
        ['/second', 'old']
      ])
      const changes: CookieImportChanges = { written: [], removed: new Set() }
      await writeImportedCookies(
        {
          readAllCdpCookies: async () =>
            [...jar].map(([path, value]) => ({ name: 'sid', value, domain: '.example.com', path })),
          writeCookieIdentity: async ({ value }) => {
            jar.set('/', value)
          },
          deleteCdpCookie: async ({ path }) => {
            jar.delete(path)
            if (path === '/first') {
              jar.set(rotatingPath, 'rotated')
            }
          }
        },
        [makeCookie('sid')],
        { log: () => {}, changes }
      )
      expect(jar.has('/first')).toBe(false)
      expect(jar.has('/second')).toBe(true)
      expect(jar.get(rotatingPath)).toBe('rotated')
      expect(changes.removed.size).toBe(1)
    }
  )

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

  it('removes only older same-name cookies sent before an import and leaves every other cookie alone', async () => {
    const top = { topLevelSite: 'https://top.example', hasCrossSiteAncestor: true }
    const slot = (
      c: Pick<CdpCookie, 'name' | 'domain' | 'path' | 'partitionKey' | 'partitionKeyOpaque'>
    ): string =>
      JSON.stringify([
        c.name,
        c.domain,
        c.path,
        c.partitionKey ?? null,
        c.partitionKeyOpaque ?? null
      ])
    const jar = new Map<string, CdpCookie>()
    // Chromium stores a dotted single-label domain host-only and percent-encodes paths.
    const put = (cookie: CdpCookie): void => {
      const stored = {
        ...cookie,
        domain: cookie.domain === '.localhost' ? 'localhost' : cookie.domain,
        path: cookie.path?.replaceAll(' ', '%20')
      }
      jar.set(slot(stored), stored)
    }
    const seed = (name: string, domain: string, path = '/', extra: Partial<CdpCookie> = {}): void =>
      put({ name, value: 'old', domain, path, session: true, ...extra })
    seed('SID', 'app.example.com') // host-only sibling: sent first on app.example.com
    seed('SID', 'deep.sub.example.com') // multi-label subdomain host-only sibling
    seed('SID', '.example.com', '/account') // deeper path: sent first on /account
    seed('SID', '.example.com', '/', { partitionKey: top }) // another partition
    seed('SID', 'app.example.com', '/', { partitionKeyOpaque: false }) // nonce partition
    seed('SID', 'example.org') // another site
    seed('theme', 'app.example.com') // another name
    seed('pref', 'app.example.com', '/a') // a path the import never reaches
    seed('token', 'app.example.com', '/') // shallower: sent after the deeper import
    seed('session', 'api.example.com') // host-only on a host the import never reaches
    seed('rejected', 'app.example.com') // its import write fails, so it must survive
    seed('v20sid', '.example.com') // source row couldn't decrypt, so the live login must survive

    const changes: CookieImportChanges = { written: [], removed: new Set() }
    const phase = await writeImportedCookies(
      {
        // The batch drops the rejected row silently, as Network.setCookies does.
        writeCookieIdentities: async (identities) =>
          identities.filter((id) => id.name !== 'rejected').forEach((id) => put(toCdpCookie(id))),
        writeCookieIdentity: async (identity) => {
          if (identity.name === 'rejected') {
            throw new Error('Could not import cookie rejected')
          }
          put(toCdpCookie(identity))
        },
        readAllCdpCookies: async () => [...jar.values()],
        deleteCdpCookie: async (target: CdpCookieSlot) => void jar.delete(slot(target))
      },
      [
        makeCookie('SID', { value: 'fresh' }),
        makeCookie('pref', { domain: 'app.example.com', path: '/b', value: 'fresh' }),
        makeCookie('token', { domain: 'app.example.com', path: '/admin', value: 'fresh' }),
        makeCookie('session', { domain: 'www.example.com', value: 'fresh' }),
        makeCookie('lsid', { domain: '.localhost', secure: false, value: 'fresh' }),
        makeCookie('enc', { domain: 'app.example.com', value: 'root' }),
        makeCookie('enc', { domain: 'app.example.com', path: '/a b', value: 'deep' }),
        makeCookie('rejected', { domain: '.example.com', value: 'fresh' }),
        makeCookie('v20sid', { domain: 'app.example.com', value: 'fresh' })
      ],
      {
        log: () => {},
        changes,
        protectedSlots: [
          {
            name: 'v20sid',
            domain: '.example.com',
            path: '/',
            partition: { status: 'unpartitioned' }
          }
        ]
      }
    )

    expect(phase.importedCount).toBe(8)
    expect(changes.written.find((row) => row.n === 'lsid')).toMatchObject({
      d: 'localhost',
      p: '/'
    })
    expect(changes.written.find((row) => row.n === 'enc' && row.p !== '/')).toMatchObject({
      d: 'app.example.com',
      p: '/a%20b'
    })
    expect(
      [...jar.values()]
        .map(
          (c) =>
            `${c.name}=${c.value}@${c.domain}${c.path}${c.partitionKey ? ' (top)' : c.partitionKeyOpaque !== undefined ? ' (nonce)' : ''}`
        )
        .sort()
    ).toEqual([
      'SID=fresh@.example.com/',
      'SID=old@.example.com/ (top)',
      'SID=old@app.example.com/ (nonce)',
      'SID=old@example.org/',
      'enc=deep@app.example.com/a%20b',
      'enc=root@app.example.com/',
      'lsid=fresh@localhost/',
      'pref=fresh@app.example.com/b',
      'pref=old@app.example.com/a',
      'rejected=old@app.example.com/',
      'session=fresh@www.example.com/',
      'session=old@api.example.com/',
      'theme=old@app.example.com/',
      'token=fresh@app.example.com/admin',
      'token=old@app.example.com/',
      'v20sid=fresh@app.example.com/',
      'v20sid=old@.example.com/'
    ])
  })

  it('protects live undecryptable Chromium rows from shadow deletion and ignores expired ones', () => {
    const expiredChrome = 11644473601000000n // 1970-01-01T00:00:01Z
    const base = {
      host_key: '.example.com',
      name: 'SID',
      path: '/',
      value: '',
      encrypted_value: new Uint8Array(Buffer.from('v20opaque-bytes')),
      expires_utc: 0n,
      is_secure: 1n,
      is_httponly: 1n,
      samesite: -1n
    }
    const rows = [
      base,
      { ...base, path: '/expired', expires_utc: expiredChrome },
      { ...base, host_key: 'app.example.com', value: 'plain', encrypted_value: new Uint8Array() }
    ]
    const unpartitioned = { status: 'unpartitioned' as const }
    const context: ChromiumRowScanContext = {
      browser: { label: 'Chrome' },
      options: {},
      sourceRows: rows,
      plannedSourceRows: new Set(rows),
      partitionBySourceRow: new Map(rows.map((row) => [row, unpartitioned])),
      sourceKey: null,
      sourceSchemaVersion: 24,
      skipped: 0,
      decryptFailed: 0,
      appBoundFailed: 0,
      keyringUnavailableFailed: 0,
      integritySkipped: 0,
      nonTransplantableSkipped: 0,
      partitionSkipped: 0,
      googleCookiesSkipped: 0,
      decryptedCookies: [],
      protectedSlots: [],
      sourceDomainValidity: new Map<string, boolean>()
    }

    expect(scanChromiumCookieRows(context)).toBeNull()
    expect(context.protectedSlots).toEqual([
      { name: 'SID', domain: '.example.com', path: '/', partition: unpartitioned }
    ])
  })

  it('counts slot collisions as skipped and falls back to earlier rows when the last one is rejected', async () => {
    const written = new Map<string, CookieClearIdentity>()
    const put = (identity: CookieClearIdentity): void => {
      if (identity.value === 'rejected') {
        return
      }
      written.set(`${identity.name}@${identity.domain}${identity.path}`, identity)
    }
    const phase = await writeImportedCookies(
      {
        writeCookieIdentities: async (identities) => identities.forEach(put),
        readAllCdpCookies: async () => [...written.values()].map(toCdpCookie),
        writeCookieIdentity: async (identity) => {
          if (identity.value === 'rejected') {
            throw new Error('rejected by store')
          }
          put(identity)
        },
        deleteCdpCookie: async () => {}
      },
      [
        makeCookie('session', { domain: 'localhost', value: 'port-3000' }),
        makeCookie('session', { domain: 'localhost', value: 'port-5173' }),
        makeCookie('fallback', { domain: 'localhost', value: 'first' }),
        makeCookie('fallback', { domain: 'localhost', value: 'second' }),
        makeCookie('fallback', { domain: 'localhost', value: 'rejected' })
      ],
      { log: () => {} }
    )
    expect(phase.importedCount).toBe(2)
    expect(phase.writeRejected).toBe(1)
    expect(phase.slotCollisions).toBe(2)
    expect([...written.values()].map((identity) => `${identity.name}=${identity.value}`)).toEqual([
      'session=port-5173',
      'fallback=second'
    ])

    // Happy-path batch with no unconfirmed writes still removes shadowing siblings via the verified snapshot.
    const deleted: CdpCookieSlot[] = []
    const happyJar = new Map<string, CdpCookie>([
      [
        'SID@app.example.com/',
        { name: 'SID', value: 'stale', domain: 'app.example.com', path: '/' }
      ]
    ])
    const happy = await writeImportedCookies(
      {
        writeCookieIdentities: async (identities) =>
          identities.forEach((id) =>
            happyJar.set(`${id.name}@${id.domain}${id.path}`, toCdpCookie(id))
          ),
        readAllCdpCookies: async () => [...happyJar.values()],
        writeCookieIdentity: async () => {},
        deleteCdpCookie: async (slot) => {
          deleted.push(slot)
          happyJar.delete(`${slot.name}@${slot.domain}${slot.path}`)
        }
      },
      [makeCookie('SID', { domain: '.example.com', value: 'fresh' })],
      { log: () => {} }
    )
    expect(happy.importedCount).toBe(1)
    expect(deleted).toEqual([{ name: 'SID', domain: 'app.example.com', path: '/' }])
  })
})
