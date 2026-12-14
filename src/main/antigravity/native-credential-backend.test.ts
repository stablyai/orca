import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import * as nativeFileCredentials from './native-file-credentials'
import * as nativeLinuxCredentials from './native-linux-credentials'
import { createAntigravityHostCredentialBackend } from './native-credential-backend'
import { credential } from './native-account-test-fixtures'
import { parseAntigravityNativeCredential } from './native-credential-codec'

const NOW = Date.UTC(2026, 0, 15, 12)
let home: string

beforeEach(async () => {
  home = await mkdtemp(path.join(tmpdir(), 'agy-host-backend-'))
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')
  vi.spyOn(nativeFileCredentials, 'isAntigravityContainerOrWslHost').mockReturnValue(false)
  for (const name of [
    'SSH_TTY',
    'SSH_CLIENT',
    'SSH_CONNECTION',
    'WSL_DISTRO_NAME',
    'WSL_INTEROP'
  ]) {
    vi.stubEnv(name, '')
  }
  vi.stubEnv('DBUS_SESSION_BUS_ADDRESS', 'unix:path=/run/user/1000/bus')
  vi.stubEnv('AGY_CLI_FORCE_FILE_TOKEN_STORAGE', '')
})

afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  await rm(home, { recursive: true, force: true })
})

async function writeAgyLogin(markerAgeMs: number | null): Promise<string> {
  const root = path.join(home, '.gemini', 'antigravity-cli')
  await mkdir(path.join(root, 'cache'), { recursive: true })
  const token = credential('file-login')
  await writeFile(path.join(root, 'antigravity-oauth-token'), token, { mode: 0o600 })
  if (markerAgeMs === null) {
    return token
  }
  const marker = path.join(root, 'cache', 'antigravity-keyring-unavailable')
  await writeFile(marker, '')
  const at = new Date(NOW - markerAgeMs)
  await utimes(marker, at, at)
  return token
}

it.skipIf(process.platform === 'win32')(
  'reads the token file agy uses for the hour after its keyring timed out',
  async () => {
    const token = await writeAgyLogin(10 * 60_000)
    vi.spyOn(nativeLinuxCredentials, 'readAntigravityLinuxCredential').mockRejectedValue(
      new Error('Your Linux keyring is locked')
    )

    const current = await createAntigravityHostCredentialBackend(home).read()

    expect(current?.contents).toBe(token)
  }
)

it.skipIf(process.platform === 'win32')(
  'reads the keyring again once agy would retry it after an expired marker',
  async () => {
    await writeAgyLogin(2 * 60 * 60_000)
    const keyringLogin = credential('keyring-login')
    vi.spyOn(nativeLinuxCredentials, 'readAntigravityLinuxCredential').mockResolvedValue(
      parseAntigravityNativeCredential(keyringLogin)
    )

    const current = await createAntigravityHostCredentialBackend(home).read()

    expect(current?.contents).toBe(keyringLogin)
  }
)

it.skipIf(process.platform === 'win32')(
  'reads the token file when AGY_CLI_FORCE_FILE_TOKEN_STORAGE keeps agy off the keyring',
  async () => {
    const token = await writeAgyLogin(null)
    vi.spyOn(nativeLinuxCredentials, 'readAntigravityLinuxCredential').mockRejectedValue(
      new Error('Your Linux keyring is locked')
    )
    vi.stubEnv('AGY_CLI_FORCE_FILE_TOKEN_STORAGE', 'TRUE')

    const current = await createAntigravityHostCredentialBackend(home).read()

    expect(current?.contents).toBe(token)
  }
)
