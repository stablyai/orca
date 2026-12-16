import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { importCookiesFromFile } from './import-cookie-file'
import { readCookieImportRecord, recordCookieImport } from '../refresh/browser-cookie-import-record'
import { cookieFingerprint } from '../refresh/cookie-import-fingerprints'

let directory: string
let failure: string
const login = { name: 'sid', domain: 'example.com', value: 'browser' }
vi.mock('electron', () => ({
  app: { getPath: () => directory },
  session: { fromPartition: () => login }
}))
vi.mock('../../sessions/profiles/browser-session-registry', () => ({
  browserSessionRegistry: {
    profileIdForPartition: () => 'default',
    ensureSessionInitialized: async () => {}
  }
}))
vi.mock('../storage/browser-cookie-session-target', () => ({
  cookieImportTarget: (partition: string) => ({
    partition,
    mutationLockOwner: login,
    openWriteStore: () => ({
      readAllCdpCookies: async () => {
        if (failure === 'readback' && login.value === 'manual') {
          throw new Error('lost debugger')
        }
        return [login]
      },
      writeCookieIdentities: async (cookies: { value: string }[]) => {
        login.value = cookies[0]!.value
      },
      writeCookieIdentity: async ({ value }: { value: string }) => {
        login.value = value
      },
      dispose: () => {}
    }),
    flushStore: async () => {
      if (failure === 'flush') {
        throw new Error('disk full')
      }
    }
  })
}))
vi.mock('../session-restore/browser-session-cookie-save-now', () => ({
  saveSessionCookiesAfterImport: async () =>
    failure === 'session' ? { ok: false, reason: 'disk full' } : null
}))

it.each(['readback', 'flush', 'session', 'record'])(
  'revokes the previous browser record after a manual write even if %s fails',
  async (step) => {
    directory = mkdtempSync(join(tmpdir(), 'orca-manual-import-'))
    failure = step
    const partition = `persist:manual-${step}`
    login.value = 'browser'
    try {
      const initial = {
        source: { browserFamily: 'chrome', profileDirectory: 'Default', profileName: 'Personal' },
        at: 1,
        full: true,
        sites: { 'example.com': { importedAt: 1, cookies: [cookieFingerprint(login)] } }
      }
      const previous = await recordCookieImport(partition, initial)
      expect(previous).not.toBeNull()
      const path = join(directory, 'cookies.json')
      writeFileSync(path, JSON.stringify([{ ...login, value: 'manual' }]))
      const recordsPath = join(directory, 'browser-cookie-import-records.json')
      if (step === 'record') {
        rmSync(recordsPath)
        mkdirSync(recordsPath)
      }
      const result = await importCookiesFromFile(path, partition)
      expect(result.ok).toBe(false)
      expect(login.value).toBe('manual')
      expect(await readCookieImportRecord(partition)).toBeNull()
      expect(
        await recordCookieImport(partition, { ...initial, expectedRecord: previous })
      ).toBeNull()
      if (step === 'record') {
        rmSync(recordsPath, { recursive: true })
        await recordCookieImport('persist:unrelated', initial)
        const saved = JSON.parse(readFileSync(recordsPath, 'utf8'))
        expect(Object.keys(saved.partitions)).toEqual(['persist:unrelated'])
      }
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  }
)
