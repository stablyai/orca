import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Cookie } from 'electron'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { setSecretStore } from '../../../../shared/secure-storage/secret-store'
import { requireCdpCookies, type CdpCookie } from '../browser-cdp-cookie'
import { cdpCookieScopeKey } from '../browser-cookie-clear-store'
import { planBrowserPartitionCookieCopy } from '../browser-partition-cookie-copy'
import {
  exactCookieIdentity,
  groupByScope,
  noteScopeChange,
  savedCookieLiveSignature,
  savedCookiesAfterChanges,
  valueScopeChange,
  withoutObservedUnrestored,
  withUnrestoredCookies,
  type ScopeChange
} from './browser-session-cookie-scopes'
import {
  configureBrowserSessionCookieSnapshots,
  readSessionCookieSnapshot,
  snapshotPath,
  writeSessionCookieSnapshot
} from './browser-session-cookie-snapshot-file'

function sessionCookie(overrides: Partial<CdpCookie> = {}): CdpCookie {
  return {
    name: 'sid',
    value: 'old',
    domain: 'example.com',
    path: '/',
    secure: true,
    httpOnly: false,
    session: true,
    ...overrides
  }
}

function liveCookie(overrides: Partial<Cookie> = {}): Cookie {
  return {
    name: 'sid',
    value: 'live',
    domain: 'example.com',
    hostOnly: true,
    path: '/',
    secure: true,
    httpOnly: false,
    session: true,
    sameSite: 'unspecified',
    ...overrides
  }
}

describe('exact cookie identity through quit and inventory (C5.1 / C5.7)', () => {
  it('quit preserves unchanged siblings in a changed multi-member scope without resurrecting rotated values', () => {
    const unpartitioned = sessionCookie({ value: 'u1' })
    const partitioned = sessionCookie({
      value: 'p1',
      partitionKey: { topLevelSite: 'https://a.example', hasCrossSiteAncestor: false }
    })
    const key = cdpCookieScopeKey(unpartitioned)!
    const saved = groupByScope([unpartitioned, partitioned], cdpCookieScopeKey)
    const changed = new Map<string, ScopeChange>([
      [key, valueScopeChange([savedCookieLiveSignature(unpartitioned)])]
    ])
    const live = [liveCookie({ value: 'u2' }), liveCookie({ value: 'p1' })]

    const result = savedCookiesAfterChanges(saved, changed, live, { preserveUncertain: true })

    expect(result.certain).toBe(false)
    expect(result.cookies.map((c) => [c.value, c.partitionKey?.topLevelSite])).toEqual([
      ['p1', 'https://a.example']
    ])
  })

  it('quit drops a changed multi-member scope when no live session cookies remain (sign-out sticks)', () => {
    const unpartitioned = sessionCookie({ value: 'u1' })
    const partitioned = sessionCookie({
      value: 'p1',
      partitionKey: { topLevelSite: 'https://a.example', hasCrossSiteAncestor: false }
    })
    const key = cdpCookieScopeKey(unpartitioned)!
    const saved = groupByScope([unpartitioned, partitioned], cdpCookieScopeKey)
    const changed = new Map<string, ScopeChange>([[key, 'other']])

    const result = savedCookiesAfterChanges(saved, changed, [], { preserveUncertain: true })

    expect(result.cookies).toEqual([])
  })

  it('quit drops a multi-member scope on removal, re-sign-in, or persistent replacement while a sibling remains live', () => {
    const unpartitioned = sessionCookie({ value: 'account-a' })
    const partitioned = sessionCookie({
      value: 'p1',
      partitionKey: { topLevelSite: 'https://a.example', hasCrossSiteAncestor: false }
    })
    const key = cdpCookieScopeKey(unpartitioned)!
    const saved = groupByScope([unpartitioned, partitioned], cdpCookieScopeKey)
    const changed = new Map<string, ScopeChange>([[key, 'other']])

    // 'other' covers a removal, a re-sign-in and this persistent replacement alike.
    expect(
      savedCookiesAfterChanges(
        saved,
        changed,
        [
          liveCookie({ value: 'pers', session: false, expirationDate: 9e9 }),
          liveCookie({ value: 'p1' })
        ],
        { preserveUncertain: true }
      ).cookies
    ).toEqual([])
  })

  it('quit drops rotated, attribute-changed, and ambiguous equal-value twins on value change while keeping untouched siblings', () => {
    const unpartitioned = sessionCookie({ value: 'u1', sameSite: 'Lax' })
    const partitioned = sessionCookie({
      value: 'p1',
      sameSite: 'None',
      partitionKey: { topLevelSite: 'https://a.example', hasCrossSiteAncestor: false }
    })
    const key = cdpCookieScopeKey(unpartitioned)!
    const saved = groupByScope([unpartitioned, partitioned], cdpCookieScopeKey)
    const u1Overwritten = new Map<string, ScopeChange>([
      [key, valueScopeChange([savedCookieLiveSignature(unpartitioned)])]
    ])
    const pureInsert = new Map<string, ScopeChange>([[key, valueScopeChange()]])

    // Rotated unpartitioned cookie is dropped; untouched partitioned sibling is kept.
    expect(
      savedCookiesAfterChanges(
        saved,
        u1Overwritten,
        [
          liveCookie({ value: 'u2', sameSite: 'lax' }),
          liveCookie({ value: 'p1', sameSite: 'no_restriction' })
        ],
        { preserveUncertain: true }
      ).cookies
    ).toEqual([partitioned])

    // Attribute-changed unpartitioned cookie (same value, stricter SameSite) is dropped; untouched sibling is kept.
    expect(
      savedCookiesAfterChanges(
        saved,
        u1Overwritten,
        [
          liveCookie({ value: 'u1', sameSite: 'strict' }),
          liveCookie({ value: 'p1', sameSite: 'no_restriction' })
        ],
        { preserveUncertain: true }
      ).cookies
    ).toEqual([partitioned])

    // Adding a third partitioned twin without overwrites keeps both untouched saved siblings.
    expect(
      savedCookiesAfterChanges(
        saved,
        pureInsert,
        [
          liveCookie({ value: 'u1', sameSite: 'lax' }),
          liveCookie({ value: 'p1', sameSite: 'no_restriction' }),
          liveCookie({ value: 'p2', sameSite: 'no_restriction' })
        ],
        { preserveUncertain: true }
      ).cookies
    ).toEqual([unpartitioned, partitioned])

    // Ambiguous equal-value twins: one rotated, cannot tell which partition survived, so both drop.
    const sameA = sessionCookie({ value: 'same' })
    const sameB = sessionCookie({
      value: 'same',
      partitionKey: { topLevelSite: 'https://a.example', hasCrossSiteAncestor: false }
    })
    const sameOverwritten = new Map<string, ScopeChange>([
      [key, valueScopeChange([savedCookieLiveSignature(sameA)])]
    ])
    expect(
      savedCookiesAfterChanges(
        groupByScope([sameA, sameB], cdpCookieScopeKey),
        sameOverwritten,
        [liveCookie({ value: 'rotated' }), liveCookie({ value: 'same' })],
        { preserveUncertain: true }
      ).cookies
    ).toEqual([])

    // Fewer live session cookies than saved rows despite value-only change: drop rather than guess.
    expect(
      savedCookiesAfterChanges(
        saved,
        u1Overwritten,
        [liveCookie({ value: 'p1', sameSite: 'no_restriction' })],
        { preserveUncertain: true }
      ).cookies
    ).toEqual([])
  })

  it('quit drops overwritten CHIPS twin signatures even when another partition still carries that signature', () => {
    const partA = sessionCookie({
      value: 'v1',
      sameSite: 'None',
      partitionKey: { topLevelSite: 'https://a.example', hasCrossSiteAncestor: false }
    })
    const partB = sessionCookie({
      value: 'v2',
      sameSite: 'None',
      partitionKey: { topLevelSite: 'https://b.example', hasCrossSiteAncestor: false }
    })
    const key = cdpCookieScopeKey(partA)!
    const saved = groupByScope([partA, partB], cdpCookieScopeKey)
    const sigA = savedCookieLiveSignature(partA)
    const sigB = savedCookieLiveSignature(partB)

    // Twin swap (A: v1->v2, B: v2->v1): both old signatures were overwritten, so both drop.
    expect(
      savedCookiesAfterChanges(
        saved,
        new Map([[key, valueScopeChange([sigA, sigB])]]),
        [
          liveCookie({ value: 'v2', sameSite: 'no_restriction' }),
          liveCookie({ value: 'v1', sameSite: 'no_restriction' })
        ],
        { preserveUncertain: true }
      ).cookies
    ).toEqual([])

    // Chain rotation (A: v1->v2, B: v2->v3): B drops instead of retaining stale v2.
    expect(
      savedCookiesAfterChanges(
        saved,
        new Map([[key, valueScopeChange([sigA, sigB])]]),
        [
          liveCookie({ value: 'v2', sameSite: 'no_restriction' }),
          liveCookie({ value: 'v3', sameSite: 'no_restriction' })
        ],
        { preserveUncertain: true }
      ).cookies
    ).toEqual([])

    // Overwrite A (v1->v3) + new partition C carrying v1: A drops, untouched B stays.
    expect(
      savedCookiesAfterChanges(
        saved,
        new Map([[key, valueScopeChange([sigA])]]),
        [
          liveCookie({ value: 'v3', sameSite: 'no_restriction' }),
          liveCookie({ value: 'v2', sameSite: 'no_restriction' }),
          liveCookie({ value: 'v1', sameSite: 'no_restriction' })
        ],
        { preserveUncertain: true }
      ).cookies
    ).toEqual([partB])

    // Overwrite-tracking cap marks all signatures overwritten: multi-member twins fail closed at
    // quit, while a rapidly rotating singleton still keeps its live value without forcing CDP.
    const changes = new Map<string, ScopeChange>()
    for (let i = 0; i < 40; i++) {
      noteScopeChange(changes, key, valueScopeChange([`sig-${i}`]))
    }
    expect(changes.get(key)).toEqual({ kind: 'value', overwritten: 'all' })
    expect(
      savedCookiesAfterChanges(
        saved,
        changes,
        [
          liveCookie({ value: 'v1', sameSite: 'no_restriction' }),
          liveCookie({ value: 'v2', sameSite: 'no_restriction' })
        ],
        { preserveUncertain: true }
      ).cookies
    ).toEqual([])
    const singletonResult = savedCookiesAfterChanges(
      groupByScope([partA], cdpCookieScopeKey),
      changes,
      [liveCookie({ value: 'v99', sameSite: 'no_restriction' })],
      { preserveUncertain: true }
    )
    expect(singletonResult.certain).toBe(true)
    expect(singletonResult.cookies).toEqual([{ ...partA, value: 'v99' }])
  })

  it('quit drops a lone saved cookie that was removed and set again (a sign-out and a new sign-in)', () => {
    const saved = groupByScope([sessionCookie({ value: 'account-a' })], cdpCookieScopeKey)
    const key = cdpCookieScopeKey(sessionCookie())!
    const changed = new Map<string, ScopeChange>([[key, 'other']])

    const result = savedCookiesAfterChanges(saved, changed, [liveCookie({ value: 'account-b' })], {
      preserveUncertain: true
    })

    expect(result.cookies).toEqual([])
  })

  it('quit does not copy a partitionless singleton Electron row value into an unrestored unpartitioned cookie', () => {
    const unrestoredCookie = sessionCookie({ value: 'saved-unpartitioned' })
    const key = cdpCookieScopeKey(unrestoredCookie)!
    const unrestored = new Map([[key, [unrestoredCookie]]])
    const saved = new Map([[key, [unrestoredCookie]]])
    const liveAll = [liveCookie({ value: 'from-partitioned-twin' })]

    const result = withUnrestoredCookies([], unrestored, { liveAll, saved })

    expect(result).toEqual([unrestoredCookie])
  })

  it('quit settles an unrestored unpartitioned session cookie when a persistent cookie replaces it', () => {
    const unrestoredCookie = sessionCookie({ value: 'old-session' })
    const key = cdpCookieScopeKey(unrestoredCookie)!
    const unrestored = new Map([[key, [unrestoredCookie]]])
    const saved = new Map([[key, [unrestoredCookie]]])
    const liveAll = [liveCookie({ value: 'new-persistent', session: false, expirationDate: 9e9 })]

    const result = withUnrestoredCookies([], unrestored, { liveAll, saved })

    expect(result).toEqual([])
  })

  it('a distinct same-scope opaque-partition row does not match or settle an unrestored opaque cookie', () => {
    const opaqueSaved = sessionCookie({ value: 'opaque-1', partitionKeyOpaque: true })
    const opaqueLive = sessionCookie({
      value: 'opaque-2',
      session: false,
      partitionKeyOpaque: true
    })
    const key = cdpCookieScopeKey(opaqueSaved)!
    const unrestored = new Map([[key, [opaqueSaved]]])

    expect(withoutObservedUnrestored(unrestored, [opaqueLive]).get(key)).toEqual([opaqueSaved])
  })
})

describe('row validation and snapshot preservation (C5.2)', () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'orca-cookie-validation-'))
    configureBrowserSessionCookieSnapshots(dir)
    setSecretStore({
      isEncryptionAvailable: () => true,
      encryptString: (text) => Buffer.from(text, 'utf8'),
      decryptString: (cipher) => cipher.toString('utf8'),
      describeProtectionGap: () => null
    })
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  const invalidRows: unknown[] = [
    { name: 'sid', value: 'v', session: true },
    { name: 'sid', value: 'v', domain: '', session: true },
    { name: 'sid', value: 'v', domain: 'example.com', session: true, partitionKey: {} },
    { name: 'sid', value: 'v', domain: 'example.com', session: true, partitionKey: [] },
    {
      name: 'sid',
      value: 'v',
      domain: 'example.com',
      session: true,
      partitionKey: { topLevelSite: '', hasCrossSiteAncestor: false }
    },
    {
      name: 'sid',
      value: 'v',
      domain: 'example.com',
      session: true,
      partitionKey: { topLevelSite: 'https://a.example' }
    },
    { name: 'sid', value: 'v', domain: 'example.com', session: true, partitionKey: null },
    { name: 'sid', value: 'v', domain: 'example.com', session: true, expires: Number.NaN }
  ]

  for (const row of invalidRows) {
    it(`requireCdpCookies rejects malformed row ${JSON.stringify(row)}`, () => {
      expect(() => requireCdpCookies({ cookies: [row] })).toThrow('cdp_cookies_reply_invalid')
    })
  }

  it('requireCdpCookies accepts a valid empty inventory and valid partitioned/opaque rows', () => {
    expect(requireCdpCookies({ cookies: [] })).toEqual([])
    const valid = [
      sessionCookie(),
      sessionCookie({
        partitionKey: { topLevelSite: 'https://a.example', hasCrossSiteAncestor: false }
      }),
      sessionCookie({ partitionKeyOpaque: true })
    ]
    expect(requireCdpCookies({ cookies: valid })).toEqual(valid)
  })

  it('requireCdpCookies keeps a jar readable when it holds well-formed cookies nothing here can key', () => {
    const unkeyable = [
      sessionCookie({ domain: 'example.com.' }),
      sessionCookie({
        partitionKey: { topLevelSite: 'chrome-extension://abcdef', hasCrossSiteAncestor: false }
      })
    ]

    expect(requireCdpCookies({ cookies: unkeyable })).toEqual(unkeyable)
    expect(unkeyable.map(exactCookieIdentity)).toEqual([null, null])
  })

  it('never copies a nonce partition into an unpartitioned slot or reserves that slot for it', () => {
    const nonce = sessionCookie({ partitionKeyOpaque: false })
    const plain = sessionCookie({ value: 'plain' })
    const plan = planBrowserPartitionCookieCopy([nonce, plain], [nonce], { sameJar: true })
    expect(plan.counts.skippedOpaquePartition).toBe(1)
    expect(plan.writes.map((cookie) => cookie.value)).toEqual(['plain'])
    expect(exactCookieIdentity(nonce)).toBeNull()
  })

  it('planBrowserPartitionCookieCopy rejects malformed destination rows instead of skipping reservation', () => {
    const source = [sessionCookie({ value: 'from-source' })]
    const malformedDestination = [{ name: 'sid', value: 'dest', domain: '', session: true }]

    expect(() => planBrowserPartitionCookieCopy(source, malformedDestination)).toThrow(
      'browser_partition_cookie_destination_invalid'
    )
  })

  it('snapshot reader preserves mixed valid+malformed files as unread and writer rejects unusable input', async () => {
    const file = snapshotPath('mixed')
    await writeSessionCookieSnapshot(file, [sessionCookie()])
    const validBytes = readFileSync(file)

    await expect(
      writeSessionCookieSnapshot(file, [{ name: 'bad', value: 'v', domain: '', session: true }])
    ).rejects.toThrow('browser_session_cookies_invalid')
    expect(readFileSync(file)).toEqual(validBytes)

    // Write a mixed-row v1 snapshot payload directly to simulate legacy/partial corruption.
    const mixedPayload = JSON.stringify({
      format: 'orca-browser-session-cookies-v1',
      cookies: Buffer.from(
        JSON.stringify([
          sessionCookie(),
          { name: 'broken', value: 'x', domain: '', session: true }
        ]),
        'utf8'
      ).toString('base64')
    })
    const { writeFileSync } = await import('node:fs')
    writeFileSync(file, mixedPayload)

    // Mixed rows must return null (unread/preserved), never silently drop the malformed row.
    expect(await readSessionCookieSnapshot(file)).toBeNull()
  })
})
