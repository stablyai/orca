import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { agyCredentialPresence } from '../login/agy-credential-presence'
import { credential } from '../accounts/native-account-test-fixtures'
import { createAntigravityHostCredentialBackend } from './native-credential-backend'
import * as fileCredentials from './native-file-credentials'
import * as linuxCredentials from './native-linux-credentials'

const LEGACY = 'antigravity-oauth-token'
const legacyLogin = credential('legacy')

let home: string
let root: string
let stageDir: string
let chatHome: string
let chatApp: string

// What a switch killed between displacing the live token and publishing the next one leaves.
function interruptSwitch(name: string, held: string): void {
  mkdirSync(stageDir, { mode: 0o700 })
  writeFileSync(join(stageDir, `${name}.deadbeef00000001.held`), held, { mode: 0o400 })
  writeFileSync(join(stageDir, `${name}.deadbeef00000001.tmp`), credential('next'), { mode: 0o600 })
}

const presence = () =>
  agyCredentialPresence(home, {
    env: {},
    trustKeyringFallbackMarker: false,
    requireConfirmedCredentials: true
  })
const readContents = async () =>
  (await createAntigravityHostCredentialBackend(home).read())?.contents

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

it('keeps the live path empty and both staged credentials intact during passive detection', async () => {
  interruptSwitch(LEGACY, legacyLogin)
  expect(await agyCredentialPresence(home, { env: {}, recoverStrandedLogin: false })).toBe('locked')
  expect(existsSync(join(root, LEGACY))).toBe(false)
  const attempt = join(stageDir, `${LEGACY}.deadbeef00000001`)
  expect(readFileSync(`${attempt}.held`, 'utf8')).toBe(legacyLogin)
  expect(readFileSync(`${attempt}.tmp`, 'utf8')).toBe(credential('next'))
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
})
