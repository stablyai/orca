import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ userData: '', fromPartition: vi.fn() }))

vi.mock('electron', () => ({
  app: { getPath: () => mocks.userData },
  session: { fromPartition: mocks.fromPartition }
}))

vi.mock('./browser-extension-data-removal', () => ({
  clearBrowserExtensionProfileSessionData: vi.fn()
}))

const { removeRetiredBrowserExtensionProfileStorage } = await import(
  './browser-extension-retired-profile-storage'
)

const PARTITION = 'persist:orca-browser-session-11111111-1111-1111-1111-111111111111'
const PARTITION_DIR = 'orca-browser-session-11111111-1111-1111-1111-111111111111'
let userData: string

beforeEach(() => {
  userData = mkdtempSync(join(tmpdir(), 'orca-retired-profile-'))
  mocks.userData = userData
  mocks.fromPartition.mockClear()
})

afterEach(() => {
  rmSync(userData, { recursive: true, force: true })
})

it('removes a deleted profile folder at startup without reopening its partition', async () => {
  const extensions = join(userData, 'browser-extensions')
  const retiredFile = join(extensions, 'retired-profile-storage.json')
  mkdirSync(extensions, { recursive: true })
  writeFileSync(retiredFile, JSON.stringify([PARTITION]))
  mkdirSync(join(userData, 'Partitions', PARTITION_DIR, 'Default'), { recursive: true })
  writeFileSync(join(userData, 'Partitions', PARTITION_DIR, 'Default', 'Cookies'), 'stale')

  await removeRetiredBrowserExtensionProfileStorage()

  expect(existsSync(join(userData, 'Partitions', PARTITION_DIR))).toBe(false)
  expect(existsSync(retiredFile)).toBe(false)
  expect(mocks.fromPartition).not.toHaveBeenCalled()
})
