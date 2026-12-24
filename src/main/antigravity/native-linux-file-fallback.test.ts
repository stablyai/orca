import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { agyCredentialPresence } from './agy-credential-presence'
import { copyAgyLoginIntoOrcaHome } from './agy-login-copy'
import { credential } from './native-account-test-fixtures'
import { createAntigravityHostCredentialBackend } from './native-host-credential-backend'
import * as fileCredentials from './native-file-credentials'
import { resolveAgyCopySlot } from './agy-login-copy-slot'
import * as linuxCredentials from './native-linux-credentials'

const LEGACY = 'antigravity-oauth-token'
const UNIFIED = 'antigravity-oauth-token-unified'
const FLAG = 'antigravity-oauth-token-unified-session'
const legacyLogin = credential('legacy')
const unifiedLogin = JSON.stringify({ ...JSON.parse(credential('unified')), unified: true })

let home: string
let root: string
let stageDir: string
let chatHome: string
let chatApp: string

const put = (name: string, contents: string) =>
  writeFileSync(join(root, name), contents, { mode: 0o600 })

// What a switch killed between displacing the live token and publishing the next one leaves.
function interruptSwitch(name: string, held: string): void {
  mkdirSync(stageDir, { mode: 0o700 })
  writeFileSync(join(stageDir, `${name}.deadbeef00000001.held`), held, { mode: 0o400 })
  writeFileSync(join(stageDir, `${name}.deadbeef00000001.tmp`), credential('next'), { mode: 0o600 })
}

// A lock with a fresh lease, as a switch in another process holds.
function holdLock(name: string): void {
  const lock = join(stageDir, `${name}.switch.lock`)
  mkdirSync(lock, { mode: 0o700 })
  writeFileSync(join(lock, `${'a'.repeat(24)}.lease`), '', { mode: 0o600 })
}

const presence = () =>
  agyCredentialPresence(home, {
    env: {},
    trustKeyringFallbackMarker: false,
    requireConfirmedCredentials: true
  })
const readContents = async () =>
  (await createAntigravityHostCredentialBackend(home).read())?.contents
const copySlot = () =>
  resolveAgyCopySlot({ userHome: home, keyringBypassed: false, env: process.env })

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'agy-linux-fallback-'))
  root = join(home, '.gemini', 'antigravity-cli')
  stageDir = join(root, '.orca-credential-switch')
  chatHome = join(home, 'orca-chat')
  chatApp = join(chatHome, 'antigravity-acp')
  mkdirSync(root, { recursive: true })
  mkdirSync(chatApp, { recursive: true })
  vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')
  vi.spyOn(fileCredentials, 'isAntigravityContainerOrWslHost').mockReturnValue(false)
  vi.spyOn(fileCredentials, 'antigravityUsesFileStoreAsync').mockResolvedValue(false)
  vi.spyOn(linuxCredentials, 'readAntigravityLinuxCredential').mockResolvedValue(null)
  for (const name of [
    'SSH_TTY',
    'SSH_CLIENT',
    'SSH_CONNECTION',
    'WSL_DISTRO_NAME',
    'WSL_INTEROP',
    'AGY_CLI_FORCE_FILE_TOKEN_STORAGE',
    'AGY_UNIFIED_LOGIN'
  ]) {
    vi.stubEnv(name, '')
  }
  vi.stubEnv('DBUS_SESSION_BUS_ADDRESS', 'unix:path=/run/user/1000/bus')
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  rmSync(home, { recursive: true, force: true })
})

describe.skipIf(process.platform === 'win32')('Linux desktop token file fallback', () => {
  it.each(['presence', 'read'] as const)(
    'recovers an interrupted legacy switch on %s',
    async (via) => {
      interruptSwitch(LEGACY, legacyLogin)
      expect(await (via === 'presence' ? presence() : readContents())).toBe(
        via === 'presence' ? 'present' : legacyLogin
      )
      expect(readFileSync(join(root, LEGACY), 'utf8')).toBe(legacyLogin)
    }
  )

  it.each(['presence', 'read'] as const)(
    'recovers an interrupted unified switch on %s instead of using an older legacy login',
    async (via) => {
      put(FLAG, '')
      put(LEGACY, legacyLogin)
      interruptSwitch(UNIFIED, unifiedLogin)
      expect(await (via === 'presence' ? presence() : readContents())).toBe(
        via === 'presence' ? 'present' : unifiedLogin
      )
      expect(readFileSync(join(root, UNIFIED), 'utf8')).toBe(unifiedLogin)
    }
  )

  it('never reports a switch it cannot settle as signed out', async () => {
    interruptSwitch(LEGACY, 'not a login')
    expect(await presence()).toBe('locked')
    await expect(readContents()).rejects.toThrow()
    expect(existsSync(join(root, LEGACY))).toBe(false)
  })

  it('reports a switch still running elsewhere as locked and leaves it alone', async () => {
    interruptSwitch(LEGACY, legacyLogin)
    holdLock(LEGACY)
    expect(await presence()).toBe('locked')
    expect(existsSync(join(root, LEGACY))).toBe(false)
  })

  it('copies the legacy login into a chat home when the unified token is empty', async () => {
    put(FLAG, '')
    put(UNIFIED, '')
    put(LEGACY, legacyLogin)
    writeFileSync(join(chatApp, UNIFIED), unifiedLogin, { mode: 0o600 })
    writeFileSync(join(chatApp, FLAG), '', { mode: 0o600 })

    expect(await copySlot()).toEqual({ slot: 'legacy', needsFlag: false })
    expect(await copyAgyLoginIntoOrcaHome(chatHome, home, true)).toBe(true)
    expect(readFileSync(join(chatApp, LEGACY), 'utf8')).toBe(legacyLogin)
    expect(existsSync(join(chatApp, UNIFIED))).toBe(false)
    expect(existsSync(join(chatApp, FLAG))).toBe(false)
  })

  it('keeps the unified login when agy is only midway through rewriting it', async () => {
    put(FLAG, '')
    put(UNIFIED, '')
    put(LEGACY, legacyLogin)
    const finished = setTimeout(() => put(UNIFIED, unifiedLogin), 40)
    try {
      expect(await copyAgyLoginIntoOrcaHome(chatHome, home, true)).toBe(true)
    } finally {
      clearTimeout(finished)
    }
    expect(readFileSync(join(chatApp, UNIFIED), 'utf8')).toBe(unifiedLogin)
    expect(existsSync(join(chatApp, LEGACY))).toBe(false)
  })

  it('keeps an earlier chat copy when neither slot holds a login', async () => {
    put(FLAG, '')
    put(UNIFIED, '')
    put(LEGACY, '')
    writeFileSync(join(chatApp, UNIFIED), unifiedLogin, { mode: 0o600 })
    writeFileSync(join(chatApp, FLAG), '', { mode: 0o600 })

    expect(await copyAgyLoginIntoOrcaHome(chatHome, home, true)).toBe(false)
    expect(readFileSync(join(chatApp, UNIFIED), 'utf8')).toBe(unifiedLogin)
  })
})
