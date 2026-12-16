import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { cookieFingerprint, type CookieImportChanges } from './cookie-import-fingerprints'
import { writeImportedCookies } from '../browser-cookie-import-write'
import { cookieImportRecordRevision, readCookieImportRecord } from './browser-cookie-import-record'
import {
  revalidateRefreshSites,
  finishCookieRefresh,
  prepareCookieRefresh,
  stageBrowserCookieImport,
  type PublishCookieRecord
} from './browser-cookie-refresh'

let directory: string
const browser = {
  family: 'chrome' as const,
  label: 'Chrome',
  cookiesPath: '',
  profiles: [],
  selectedProfile: 'Default'
}
const jar = ['example.com', 'example.org'].map((domain) => ({
  domain,
  name: 'sid',
  value: 'login'
}))
vi.mock('electron', () => ({
  app: { getPath: () => directory },
  session: { fromPartition: () => jar }
}))
vi.mock('../browser-cookie-clear-store', () => ({
  openCookieClearStore: () => ({ readAllCdpCookies: async () => jar, dispose: () => {} })
}))

it('pins the follow-up to the published refresh and leaves a later sign-out alone', async () => {
  directory = mkdtempSync(join(tmpdir(), 'orca-cookie-refresh-'))
  const partition = 'persist:refresh'
  try {
    const publish = await stageBrowserCookieImport(
      browser,
      partition,
      {},
      jar.map(cookieFingerprint),
      0
    )
    await publish!()
    const record = (await readCookieImportRecord(partition))!
    const displayed = cookieImportRecordRevision(record)
    jar.shift()
    const first = await prepareCookieRefresh(browser, partition, { record, includeChanged: false })
    if ('result' in first) {
      throw new Error('Expected a refresh plan')
    }
    const stageRefresh = async () => {
      const staged: PublishCookieRecord[] = []
      const result = await finishCookieRefresh(
        partition,
        first,
        null,
        () => true,
        (commit) => staged.push(commit)
      )
      if (!result.ok || !result.summary.refresh) {
        throw new Error('Expected a refresh result')
      }
      return { refresh: result.summary.refresh, publish: staged[0]! }
    }
    const failed = await stageRefresh()
    // A directory at the destination allows the temporary write but prevents the rename.
    const path = join(directory, 'browser-cookie-import-records.json')
    rmSync(path)
    mkdirSync(path)
    await failed.publish()
    expect(failed.refresh.recordRevision).toBeUndefined()
    expect(await readCookieImportRecord(partition)).toBe(record)
    rmSync(path, { recursive: true })

    const retry = await stageRefresh()
    expect(retry.refresh.recordRevision).toBeUndefined()
    await retry.publish()
    const { keptChangedSites, recordRevision } = retry.refresh
    expect(keptChangedSites).toEqual(['example.com'])
    const published = (await readCookieImportRecord(partition))!
    expect(cookieImportRecordRevision(published)).toBe(recordRevision)
    expect(recordRevision).not.toBe(displayed)
    jar.shift()
    const followUp = await prepareCookieRefresh(browser, partition, {
      record: published,
      changedSites: keptChangedSites
    })
    expect(followUp).toMatchObject({ targets: ['example.com'] })
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

it.each([
  { writeRejectedCookies: 1 },
  { concurrentChangeSkippedCookies: 1 },
  { warning: { code: 'cookies-undecryptable', failedCookies: 1, reason: 'unknown' } },
  { partitionSkippedCookies: 1 }
] as const)('does not mark a refresh with %o as current', async (failure) => {
  directory = mkdtempSync(join(tmpdir(), 'orca-cookie-refresh-'))
  const partition = 'persist:incomplete'
  try {
    const expired = cookieFingerprint({
      name: 'sid',
      domain: 'example.net',
      value: 'old',
      expires: 1
    })
    const publish = await stageBrowserCookieImport(browser, partition, {}, [expired], 0)
    await publish!()
    const record = (await readCookieImportRecord(partition))!
    const plan = await prepareCookieRefresh(browser, partition, { record })
    if ('result' in plan) {
      throw new Error('Expected a refresh plan')
    }
    expect(plan.targets).toEqual(['example.net'])
    const staged: PublishCookieRecord[] = []
    const result = await finishCookieRefresh(
      partition,
      plan,
      {
        ok: true,
        profileId: '',
        summary: {
          totalCookies: 1,
          importedCookies: 0,
          skippedCookies: 1,
          ...failure,
          domains: []
        }
      },
      () => true,
      (commit) => staged.push(commit)
    )
    expect(result).toMatchObject({
      ok: true,
      summary: { ...failure, refresh: { upToDateSites: [], refreshedSites: [] } }
    })
    await staged[0]!()
    expect(await readCookieImportRecord(partition)).toEqual(record)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

it.each([
  { signOut: 'before', theme: 'dark' },
  { signOut: 'before', theme: 'light' },
  { signOut: 'after', theme: 'light' }
])(
  'keeps a sign-out $signOut validation protected when only the $theme theme writes',
  async ({ signOut, theme }) => {
    directory = mkdtempSync(join(tmpdir(), 'orca-cookie-refresh-'))
    const partition = 'persist:partial'
    const domain = 'example.net'
    const preference = { domain, name: 'theme', value: 'dark' }
    const initialSize = jar.length
    const session = { domain, name: 'sid', value: 'login' }
    jar.push(preference, session)
    try {
      const publish = await stageBrowserCookieImport(
        browser,
        partition,
        {},
        [preference, session].map(cookieFingerprint),
        0
      )
      await publish!()
      if (signOut === 'before') {
        jar.pop()
      }
      const record = (await readCookieImportRecord(partition))!
      const plan = await prepareCookieRefresh(browser, partition, {
        record,
        includeChanged: signOut === 'before'
      })
      if ('result' in plan) {
        throw new Error('Expected a refresh plan')
      }
      expect(await revalidateRefreshSites(partition, plan)).toEqual(['example.net'])
      if (signOut === 'after') {
        jar.pop()
      }
      preference.value = theme
      const staged: PublishCookieRecord[] = []
      await finishCookieRefresh(
        partition,
        plan,
        {
          ok: true,
          profileId: '',
          summary: {
            totalCookies: 2,
            importedCookies: 1,
            skippedCookies: 1,
            writeRejectedCookies: 1,
            domains: [domain]
          }
        },
        () => true,
        (commit) => staged.push(commit),
        { written: [cookieFingerprint(preference)], removed: new Set() }
      )
      await staged[0]!()
      const published = (await readCookieImportRecord(partition))!
      expect(await prepareCookieRefresh(browser, partition, { record: published })).toMatchObject({
        keptChangedSites: ['example.net'],
        targets: []
      })
      if (signOut === 'after') {
        jar.push(session)
        expect(await prepareCookieRefresh(browser, partition, { record: published })).toMatchObject(
          {
            targets: ['example.net']
          }
        )
      }
    } finally {
      jar.length = initialSize
      rmSync(directory, { recursive: true, force: true })
    }
  }
)

it('keeps a sign-out during a refresh even when the source no longer has the site', async () => {
  directory = mkdtempSync(join(tmpdir(), 'orca-cookie-refresh-'))
  const partition = 'persist:empty-source'
  const login = { domain: 'example.dev', name: 'sid', value: 'previous' }
  const initialSize = jar.length
  jar.push(login)
  try {
    const publish = await stageBrowserCookieImport(
      browser,
      partition,
      {},
      [cookieFingerprint(login)],
      0
    )
    await publish!()
    const record = (await readCookieImportRecord(partition))!
    const plan = await prepareCookieRefresh(browser, partition, { record })
    if ('result' in plan) {
      throw new Error('Expected a refresh plan')
    }
    jar.pop()
    const result = await finishCookieRefresh(
      partition,
      plan,
      null,
      () => true,
      () => {}
    )
    expect(result).toMatchObject({
      summary: {
        refresh: { refreshedSites: [], upToDateSites: [], keptChangedSites: ['example.dev'] }
      }
    })
  } finally {
    jar.length = initialSize
    rmSync(directory, { recursive: true, force: true })
  }
})

it('records the imported login and removes only its confirmed shadow when a page rotates the login', async () => {
  directory = mkdtempSync(join(tmpdir(), 'orca-cookie-refresh-'))
  const partition = 'persist:rotation'
  const domain = 'example.net'
  const initialSize = jar.length
  const login = { domain, path: '/', name: 'sid', value: 'previous' }
  const shadow = { ...login, path: '/account' }
  jar.push(login, shadow)
  try {
    const publish = await stageBrowserCookieImport(
      browser,
      partition,
      {},
      [login, shadow].map(cookieFingerprint),
      0
    )
    await publish!()
    const record = (await readCookieImportRecord(partition))!
    const plan = await prepareCookieRefresh(browser, partition, { record })
    if ('result' in plan) {
      throw new Error('Expected a refresh plan')
    }
    const changes: CookieImportChanges = { written: [], removed: new Set() }
    const phase = await writeImportedCookies(
      {
        readAllCdpCookies: async () => jar,
        writeCookieIdentity: async ({ value }) => {
          login.value = value
        },
        writeCookieIdentities: async ([identity]) => {
          login.value = identity!.value
        },
        deleteCdpCookie: async (slot) => {
          if (slot.path === '/account') {
            jar.splice(jar.indexOf(shadow), 1)
          }
        }
      },
      [
        {
          ...login,
          url: 'https://example.net/',
          value: 'imported',
          secure: true,
          httpOnly: true,
          sameSite: 'lax',
          expirationDate: undefined,
          partition: { status: 'unpartitioned' }
        }
      ],
      { log: () => {}, changes }
    )
    login.value = 'page-rotation'
    const staged: PublishCookieRecord[] = []
    const result = await finishCookieRefresh(
      partition,
      plan,
      {
        ok: true,
        profileId: '',
        summary: {
          totalCookies: 1,
          importedCookies: phase.importedCount,
          skippedCookies: 0,
          domains: [...phase.domains]
        }
      },
      () => true,
      (commit) => staged.push(commit),
      changes
    )
    expect(result).toMatchObject({
      summary: {
        refresh: { refreshedSites: [], upToDateSites: [], keptChangedSites: ['example.net'] }
      }
    })
    await staged[0]!()
    const published = (await readCookieImportRecord(partition))!
    expect(published.lastRefreshedAt).toBeUndefined()
    expect(await prepareCookieRefresh(browser, partition, { record: published })).toMatchObject({
      targets: [],
      keptChangedSites: ['example.net']
    })
    login.value = 'imported'
    expect(await prepareCookieRefresh(browser, partition, { record: published })).toMatchObject({
      targets: ['example.net']
    })
  } finally {
    jar.length = initialSize
    rmSync(directory, { recursive: true, force: true })
  }
})

it.each([false, true])(
  'keeps only sites changed during source loading with includeChanged=%s',
  async (includeChanged) => {
    directory = mkdtempSync(join(tmpdir(), 'orca-cookie-refresh-'))
    const partition = `persist:loading-${includeChanged}`
    const initialSize = jar.length
    const first = { name: 'sid', value: 'old', domain: 'example.net' }
    const other = { ...first, domain: 'example.dev' }
    jar.push(other, first)
    try {
      const publish = await stageBrowserCookieImport(
        browser,
        partition,
        {},
        [first, other].map(cookieFingerprint),
        0
      )
      await publish!()
      const record = (await readCookieImportRecord(partition))!
      if (includeChanged) {
        other.value = 'already-changed'
      }
      const plan = await prepareCookieRefresh(browser, partition, { record, includeChanged })
      if ('result' in plan) {
        throw new Error('Expected a refresh plan')
      }
      jar.pop()
      const phase = await writeImportedCookies(
        {
          readAllCdpCookies: async () => jar,
          writeCookieIdentity: async ({ domain, name, value }) => {
            const live = jar.find((row) => row.domain === domain)
            if (live) {
              live.value = value
            } else {
              jar.push({ domain: domain!, name, value })
            }
          }
        },
        [first, other].map(({ domain, name }) => ({
          url: `https://${domain}/`,
          domain,
          name,
          value: 'fresh',
          path: '/',
          secure: true,
          httpOnly: true,
          sameSite: 'lax',
          expirationDate: undefined,
          partition: { status: 'unpartitioned' }
        })),
        {
          log: () => {},
          refreshSites: (snapshot) => revalidateRefreshSites(partition, plan, snapshot)
        }
      )
      expect(jar.slice(initialSize)).toEqual([
        { name: 'sid', domain: 'example.dev', value: 'fresh' }
      ])
      expect(plan.keptChangedSites).toEqual(['example.net'])
      expect(phase).toMatchObject({
        aborted: false,
        importedCount: 1,
        concurrentChanges: 1,
        writeRejected: 0
      })
    } finally {
      jar.length = initialSize
      rmSync(directory, { recursive: true, force: true })
    }
  }
)

it('revokes only the superseded revision when publishing a replacement source fails', async () => {
  directory = mkdtempSync(join(tmpdir(), 'orca-cookie-refresh-'))
  const partition = 'persist:replacement'
  const stage = (selectedProfile: string) =>
    stageBrowserCookieImport(
      { ...browser, selectedProfile },
      partition,
      {},
      [cookieFingerprint({ domain: 'example.net', name: 'sid', value: selectedProfile })],
      0
    )
  try {
    await (await stage('A'))!()
    const publishB = (await stage('B'))!
    const path = join(directory, 'browser-cookie-import-records.json')
    rmSync(path)
    mkdirSync(path)
    expect(await publishB()).toBe(false)
    expect(await readCookieImportRecord(partition)).toBeNull()
    rmSync(path, { recursive: true })
    await (await stage('C'))!()
    const stale = (await stage('D'))!
    await (await stage('E'))!()
    expect(await stale()).toBe(false)
    expect((await readCookieImportRecord(partition))?.source.profileDirectory).toBe('E')
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
