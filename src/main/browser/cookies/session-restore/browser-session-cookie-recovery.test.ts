import type * as CookieDebugger from '../browser-cookie-debugger-session'
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { session } from 'electron'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setSecretStore } from '../../../../shared/secure-storage/secret-store'
import { replaceRouteCookieNotice } from '../client-route/browser-route-cookie-notices'
import { beginCookiePartitionClear } from '../refresh/browser-cookie-import-record'
import { clearBrowserCookieJar } from './browser-session-cookie-clear'
import { restoreSnapshotTargets } from './browser-session-cookie-restore'
import { readSessionCookieRestoreDetail } from './browser-session-cookie-save-now'
import { writeSessionCookieSnapshot } from './browser-session-cookie-snapshot-file'
import { stopTrackingSessionCookies } from './browser-session-cookie-tracker'
import { fakeSession, sessionCookie } from './testing/fake-cookie-session.test-fixture'

const rejected = new Set<string>()
let jar: ReturnType<typeof fakeSession>
let directory: string
let filePath: string
const partition = 'persist:recovery'
const restore = () => restoreSnapshotTargets([{ partition, filePath, label: 'default' }])

vi.mock('electron', () => ({ session: { fromPartition: () => jar } }))
vi.mock('../../sessions/profiles/browser-session-registry', () => ({ browserSessionRegistry: {} }))
vi.mock('../browser-cookie-debugger-session', async (original) => ({
  ...(await original<typeof CookieDebugger>()),
  openCookieDebuggerSession: () => ({
    attach: async () => ({
      debugger: { sendCommand: async () => ({ cookies: [], success: false }) }
    }),
    dispose: () => {}
  })
}))

beforeEach(() => {
  jar = fakeSession(rejected)
  directory = mkdtempSync(join(tmpdir(), 'orca-restore-recovery-'))
  filePath = join(directory, 'default.json')
  setSecretStore({
    isEncryptionAvailable: () => true,
    encryptString: (text) => Buffer.from(text),
    decryptString: (bytes) => bytes.toString(),
    describeProtectionGap: () => null
  })
})

afterEach(() => {
  rejected.clear()
  stopTrackingSessionCookies(filePath)
  rmSync(directory, { force: true, recursive: true })
})

it('rewrites a failed wipe before immediate readmission can replay the old file', async () => {
  await writeSessionCookieSnapshot(filePath, [sessionCookie('sid', 'example.com')])
  await restore()
  expect(jar.names()).toEqual(['sid'])
  renameSync(filePath, `${filePath}.old`)
  mkdirSync(filePath)
  await expect(clearBrowserCookieJar(session.fromPartition(partition))).rejects.toThrow()
  rmSync(filePath, { recursive: true })
  renameSync(`${filePath}.old`, filePath)
  await restore()
  expect(jar.names()).toEqual([])
  expect(existsSync(filePath)).toBe(false)
})

it('removes an unkeyable sealed row on a full wipe', async () => {
  await writeSessionCookieSnapshot(filePath, [sessionCookie('sid', 'example.com.')])
  await restore()
  await clearBrowserCookieJar(session.fromPartition(partition))
  expect(existsSync(filePath)).toBe(false)
})

it('offers reset only after a repeated refusal and invalidates it on the next clear', async () => {
  rejected.add('sid')
  await writeSessionCookieSnapshot(filePath, [sessionCookie('sid', 'example.com')])
  await restore()
  expect(readSessionCookieRestoreDetail(partition).recoveryId).toBeUndefined()
  await restore()
  const failure = readSessionCookieRestoreDetail(partition)
  expect(failure.outcome).toBe('incomplete')
  expect(failure.recoveryId).toBeTruthy()
  const oldNotice = replaceRouteCookieNotice(partition, 1, () => {})
  await restore()
  expect(readSessionCookieRestoreDetail(partition).recoveryId).not.toBe(failure.recoveryId)
  const newNotice = replaceRouteCookieNotice(partition, 1, () => {})
  expect(newNotice).not.toBe(oldNotice)
  beginCookiePartitionClear(partition)()
  expect(readSessionCookieRestoreDetail(partition).recoveryId).toBeUndefined()
  rejected.clear()
  await restore()
  expect(readSessionCookieRestoreDetail(partition).outcome).toBe('complete')
})
