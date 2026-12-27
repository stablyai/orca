import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type * as NativeFileCredentials from '../credentials/native-file-credentials'

const mocks = vi.hoisted(() => ({
  antigravityUsesFileStoreAsync: vi.fn(),
  resolveAgyCopySlot: vi.fn()
}))

vi.mock('../credentials/native-file-credentials', async (importOriginal) => {
  const actual = await importOriginal<typeof NativeFileCredentials>()
  return {
    ...actual,
    antigravityUsesFileStoreAsync: mocks.antigravityUsesFileStoreAsync
  }
})

vi.mock('../login/agy-login-copy-slot', () => ({
  resolveAgyCopySlot: mocks.resolveAgyCopySlot
}))

import { ANTIGRAVITY_UNIFIED_SESSION_FILE } from '../credentials/native-credential-slot'
import { agyDiscoveryHomeArgs } from './agy-discovery-home'

const dirs: string[] = []
afterEach(() => {
  vi.clearAllMocks()
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('agyDiscoveryHomeArgs Linux non-bypassed unified fallback', () => {
  it('stages the unified token and session flag when resolveAgyCopySlot selects unified with needsFlag', async () => {
    const root = mkdtempSync(join(tmpdir(), 'orca-agy-fallback-'))
    dirs.push(root)
    const sourceHome = join(root, '.gemini')
    const appData = join(sourceHome, 'antigravity-cli')
    mkdirSync(appData, { recursive: true })
    writeFileSync(join(appData, 'antigravity-oauth-token-unified'), '{"token":"unified"}')

    mocks.antigravityUsesFileStoreAsync.mockResolvedValue(false)
    mocks.resolveAgyCopySlot.mockResolvedValue({ slot: 'unified', needsFlag: true })

    const stagingFolder = mkdtempSync(join(tmpdir(), 'orca-agy-stage-'))
    dirs.push(stagingFolder)
    const args = await agyDiscoveryHomeArgs(stagingFolder, sourceHome, {
      userHome: root,
      env: { HOME: root, DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus' }
    })
    const stagedHome = args[args.indexOf('--gemini-dir') + 1]!
    const stagedData = join(stagedHome, 'antigravity-cli')

    expect(mocks.resolveAgyCopySlot).toHaveBeenCalledWith(
      expect.objectContaining({
        userHome: root,
        appDataDir: appData,
        keyringBypassed: false
      })
    )
    expect(readFileSync(join(stagedData, 'antigravity-oauth-token-unified'), 'utf8')).toBe(
      '{"token":"unified"}'
    )
    expect(existsSync(join(stagedData, ANTIGRAVITY_UNIFIED_SESSION_FILE))).toBe(true)
  })
})
