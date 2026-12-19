import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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

describe.skipIf(process.platform === 'win32')('switching between agy login slots', () => {
  const unified = (subject: string) =>
    JSON.stringify({ ...JSON.parse(credential(subject)), unified: true })
  const root = () => path.join(home, '.gemini', 'antigravity-cli')
  const legacyFile = () => path.join(root(), 'antigravity-oauth-token')
  const unifiedFile = () => path.join(root(), 'antigravity-oauth-token-unified')
  const flag = () => path.join(root(), 'antigravity-oauth-token-unified-session')

  beforeEach(async () => {
    vi.stubEnv('AGY_CLI_FORCE_FILE_TOKEN_STORAGE', '1')
    await mkdir(root(), { recursive: true })
    await writeFile(legacyFile(), credential('old'), { mode: 0o600 })
  })

  it('writes the target slot before beforeWrite and publishes only by moving the flag', async () => {
    const next = unified('new')
    const atPublish: [string | null, boolean][] = []
    const beforeWrite = vi.fn(() => {
      atPublish.push([readFileSync(unifiedFile(), 'utf8'), existsSync(flag())])
    })

    await createAntigravityHostCredentialBackend(home).write(next, credential('old'), beforeWrite)

    expect(atPublish).toEqual([[next, false]])
    expect(existsSync(flag())).toBe(true)
    expect(readFileSync(legacyFile(), 'utf8')).toBe(credential('old'))
    expect((await createAntigravityHostCredentialBackend(home).read())?.contents).toBe(next)
  })

  it('refuses a stale source before touching either slot', async () => {
    const beforeWrite = vi.fn()

    const error = await createAntigravityHostCredentialBackend(home)
      .write(unified('new'), credential('someone-else'), beforeWrite)
      .catch((caught: unknown) => caught)

    expect(error).toMatchObject({ message: expect.stringMatching(/changed during selection/) })
    expect(error).not.toMatchObject({ published: true })
    expect(beforeWrite).not.toHaveBeenCalled()
    expect(existsSync(unifiedFile())).toBe(false)
    expect(existsSync(flag())).toBe(false)
  })

  it('reports a switch as published once the flag moved, even if the readback fails', async () => {
    const error = await createAntigravityHostCredentialBackend(home)
      .write(unified('new'), credential('old'), () => {
        writeFileSync(unifiedFile(), credential('agy-wrote'), { mode: 0o600 })
      })
      .catch((caught: unknown) => caught)

    expect(error).toMatchObject({ published: true })
    expect(existsSync(flag())).toBe(true)
  })

  it('does not mark a definite flag removal failure as published', async () => {
    await mkdir(flag())
    await writeFile(unifiedFile(), unified('old'), { mode: 0o600 })

    const error = await createAntigravityHostCredentialBackend(home)
      .write(credential('new'), unified('old'))
      .catch((caught: unknown) => caught)

    expect(error).toBeInstanceOf(Error)
    expect(error).not.toMatchObject({ published: true })
    expect(existsSync(flag())).toBe(true)
  })

  it('never writes a unified login where AGY_UNIFIED_LOGIN turns unified sign-in off', async () => {
    vi.stubEnv('AGY_UNIFIED_LOGIN', '0')

    await expect(
      createAntigravityHostCredentialBackend(home).write(unified('new'), credential('old'))
    ).rejects.toThrow(/AGY_UNIFIED_LOGIN/)
    expect(existsSync(unifiedFile())).toBe(false)
    expect(existsSync(flag())).toBe(false)
  })
})

it.skipIf(process.platform === 'win32')(
  'on a keyring host switches into the keyring item a fresh token file would sit behind',
  async () => {
    const unified = (subject: string) =>
      JSON.stringify({ ...JSON.parse(credential(subject)), unified: true })
    const keyring: Partial<Record<'legacy' | 'unified', string>> = { unified: unified('stale') }
    vi.spyOn(nativeLinuxCredentials, 'readAntigravityLinuxCredential').mockImplementation(
      async (options) => {
        const raw = keyring[options?.slot ?? 'legacy']
        return raw ? parseAntigravityNativeCredential(raw) : null
      }
    )
    vi.spyOn(nativeLinuxCredentials, 'writeAntigravityLinuxCredential').mockImplementation(
      async (contents, beforeWrite, slot = 'legacy') => {
        beforeWrite?.()
        keyring[slot] = contents
      }
    )
    const current = await writeAgyLogin(null)
    const next = unified('new')

    await createAntigravityHostCredentialBackend(home).write(next, current)

    expect(keyring.unified).toBe(next)
    const root = path.join(home, '.gemini', 'antigravity-cli')
    expect(existsSync(path.join(root, 'antigravity-oauth-token-unified'))).toBe(false)
    expect(existsSync(path.join(home, '.gemini', 'antigravity-unified-session'))).toBe(true)
    expect(readFileSync(path.join(root, 'antigravity-oauth-token'), 'utf8')).toBe(current)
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

it.skipIf(process.platform === 'win32')(
  'reads Linux unified token file across both static file mode and D-Bus keyring fallback without mutating files (#72761)',
  async () => {
    const root = path.join(home, '.gemini', 'antigravity-cli')
    await mkdir(root, { recursive: true })
    const unifiedToken = JSON.stringify({
      ...JSON.parse(credential('linux-unified')),
      unified: true
    })
    await writeFile(path.join(root, 'antigravity-oauth-token-unified'), unifiedToken, {
      mode: 0o600
    })
    await writeFile(path.join(root, 'antigravity-oauth-token-unified-session'), '', { mode: 0o600 })
    vi.spyOn(nativeLinuxCredentials, 'readAntigravityLinuxCredential').mockResolvedValue(null)

    // Keyring-unavailable fallback (D-Bus present, Secret Service absent) reads unified token file.
    const fallbackRead = await createAntigravityHostCredentialBackend(home).read()
    expect(fallbackRead?.contents).toBe(unifiedToken)
    expect(existsSync(path.join(home, '.gemini', 'antigravity-unified-session'))).toBe(false)
    expect(existsSync(path.join(root, 'antigravity-oauth-token'))).toBe(false)

    // Static file mode also honors desktop unified flag when present.
    vi.stubEnv('AGY_CLI_FORCE_FILE_TOKEN_STORAGE', '1')
    await rm(path.join(root, 'antigravity-oauth-token-unified-session'))
    await writeFile(path.join(home, '.gemini', 'antigravity-unified-session'), '', { mode: 0o600 })
    const staticRead = await createAntigravityHostCredentialBackend(home).read()
    expect(staticRead?.contents).toBe(unifiedToken)
    expect(existsSync(path.join(root, 'antigravity-oauth-token-unified-session'))).toBe(false)
  }
)
