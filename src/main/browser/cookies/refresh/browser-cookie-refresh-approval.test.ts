import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { forgetCookieImportRecord } from './browser-cookie-import-record'
import { prepareCookieRefresh, recordBrowserCookieImport } from './browser-cookie-refresh'

let directory: string
vi.mock('electron', () => ({
  app: { getPath: () => directory },
  session: { fromPartition: () => ({ cookies: { get: async () => [] } }) }
}))

it('limits a refresh approval to the original sites and lifetime of the jar', async ({
  onTestFinished
}) => {
  directory = await mkdtemp(join(tmpdir(), 'orca-refresh-'))
  onTestFinished(() => rm(directory, { recursive: true, force: true }))
  const source = {
    family: 'firefox' as const,
    selectedProfile: 'work',
    label: 'Firefox',
    profiles: [],
    cookiesPath: ''
  }
  const refresh = () =>
    prepareCookieRefresh(source, 'jar', {
      includeChanged: true,
      approval: { sites: new Set(['example.com']), generation: 0 }
    })
  await recordBrowserCookieImport(source, 'jar', {}, ['example.com'])
  expect(await refresh()).toMatchObject({ targets: ['example.com'] })
  await recordBrowserCookieImport(source, 'jar', { sites: ['example.org'] }, ['example.org'])
  expect(await refresh()).toMatchObject({ result: { ok: false } })
  await forgetCookieImportRecord('jar')
  await recordBrowserCookieImport(source, 'jar', {}, ['example.com'])
  expect(await refresh()).toMatchObject({ result: { ok: false } })
})
