import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { cookieImportRecordRevision, readCookieImportRecord } from './browser-cookie-import-record'
import {
  finishCookieRefresh,
  prepareCookieRefresh,
  stageBrowserCookieImport,
  type PublishCookieRecord
} from './browser-cookie-refresh'

let directory: string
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
  const browser = {
    family: 'chrome' as const,
    label: 'Chrome',
    cookiesPath: '',
    profiles: [],
    selectedProfile: 'Default'
  }
  const partition = 'persist:refresh'
  try {
    const publish = await stageBrowserCookieImport(
      browser,
      partition,
      {},
      ['example.com', 'example.org'],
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
    const { keptChangedSites, recordRevision } = result.summary.refresh
    expect(keptChangedSites).toEqual(['example.com'])
    await staged[0]!()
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
