import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as nativeFileCredentials from './native-file-credentials'
import * as nativeLinuxCredentials from './native-linux-credentials'
import { createAntigravityHostCredentialBackend } from './native-credential-backend'
import { credential } from '../accounts/native-account-test-fixtures'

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
})

it.skipIf(process.platform === 'win32')(
  'recovers pre-commit .held/.tmp crash stages on keyringBypassed Linux reads',
  async () => {
    vi.stubEnv('AGY_CLI_FORCE_FILE_TOKEN_STORAGE', '1')
    const root = path.join(home, '.gemini', 'antigravity-cli')
    const stageDir = path.join(root, '.orca-credential-switch')
    await mkdir(stageDir, { recursive: true, mode: 0o700 })
    const heldPath = path.join(stageDir, 'antigravity-oauth-token.deadbeef00000001.held')
    const tmpPath = path.join(stageDir, 'antigravity-oauth-token.deadbeef00000001.tmp')
    const recoveredToken = credential('recovered-bypassed')
    const nextToken = credential('next-bypassed')
    await writeFile(heldPath, recoveredToken, { mode: 0o600 })
    await writeFile(tmpPath, credential('interrupted-next'), { mode: 0o600 })

    const backend = createAntigravityHostCredentialBackend(home)
    expect((await backend.read())?.contents).toBe(recoveredToken)
    expect(readFileSync(path.join(root, 'antigravity-oauth-token'), 'utf8')).toBe(recoveredToken)
    expect(existsSync(heldPath)).toBe(false)
    expect(existsSync(tmpPath)).toBe(false)

    await backend.write(nextToken, recoveredToken)
    expect((await backend.read())?.contents).toBe(nextToken)
  }
)

it.skipIf(process.platform === 'win32')(
  'throws a published conflict without overwriting the flag if activeSlot flips during publish-on-write',
  async () => {
    const root = path.join(home, '.gemini', 'antigravity-cli')
    const desktopFlag = path.join(home, '.gemini', 'antigravity-unified-session')
    const legacyA = credential('legacy-a')
    const tokenB = JSON.stringify({ ...JSON.parse(credential('unified-b')), unified: true })
    await mkdir(root, { recursive: true })
    await writeFile(path.join(root, 'antigravity-oauth-token'), legacyA, { mode: 0o600 })
    await writeFile(path.join(root, 'antigravity-oauth-token-unified-session'), '', { mode: 0o600 })
    vi.spyOn(nativeLinuxCredentials, 'readAntigravityLinuxCredential').mockResolvedValue(null)

    const error = await createAntigravityHostCredentialBackend(home)
      .write(tokenB, legacyA, () => {
        writeFileSync(desktopFlag, 'concurrent-login', { mode: 0o600 })
      })
      .catch((caught: unknown) => caught)

    expect(error).toMatchObject({
      published: true,
      message: expect.stringMatching(/changed during selection/)
    })
    expect(readFileSync(desktopFlag, 'utf8')).toBe('concurrent-login')
  }
)
