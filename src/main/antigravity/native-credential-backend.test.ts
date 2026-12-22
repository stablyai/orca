import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as agyGate from '../../shared/shell/launch/agents/agy-shell-function'
import * as nativeFileCredentials from './native-file-credentials'
import * as nativeLinuxCredentials from './native-linux-credentials'
import { createAntigravityHostCredentialBackend } from './native-credential-backend'
import { resolveAgyCopySlot } from './native-linux-file-fallback'
import { copyAgyLoginIntoOrcaHome } from './agy-login-copy'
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
  'keeps forced-file authoritative legacy login over stale desktop unified marker and allows switching',
  async () => {
    const root = path.join(home, '.gemini', 'antigravity-cli')
    await mkdir(root, { recursive: true })
    const legacyToken = credential('legacy-active')
    const staleUnified = JSON.stringify({
      ...JSON.parse(credential('stale-unified')),
      unified: true
    })
    await writeFile(path.join(root, 'antigravity-oauth-token'), legacyToken, { mode: 0o600 })
    // Stale desktop unified flag alone must not hide legacy login or select an inactive unified token.
    await writeFile(path.join(home, '.gemini', 'antigravity-unified-session'), '', { mode: 0o600 })
    vi.stubEnv('AGY_CLI_FORCE_FILE_TOKEN_STORAGE', '1')

    expect((await createAntigravityHostCredentialBackend(home).read())?.contents).toBe(legacyToken)

    await writeFile(path.join(root, 'antigravity-oauth-token-unified'), staleUnified, {
      mode: 0o600
    })
    expect((await createAntigravityHostCredentialBackend(home).read())?.contents).toBe(legacyToken)

    // Switching from the read legacy login to a new unified account succeeds cleanly.
    const nextUnified = JSON.stringify({ ...JSON.parse(credential('next-unified')), unified: true })
    await createAntigravityHostCredentialBackend(home).write(nextUnified, legacyToken)
    expect((await createAntigravityHostCredentialBackend(home).read())?.contents).toBe(nextUnified)
    expect(existsSync(path.join(root, 'antigravity-oauth-token-unified-session'))).toBe(true)
  }
)

it.skipIf(process.platform === 'win32')(
  'falls back on Linux D-Bus null or missing secret-tool without mutating stages, while keeping locked keyrings locked (#72761)',
  async () => {
    const root = path.join(home, '.gemini', 'antigravity-cli')
    const stageDir = path.join(root, '.orca-credential-switch')
    await mkdir(stageDir, { recursive: true, mode: 0o700 })
    const unifiedToken = JSON.stringify({
      ...JSON.parse(credential('linux-unified')),
      unified: true
    })
    const heldPath = path.join(stageDir, 'antigravity-oauth-token.deadbeef00000001.held')
    const tmpPath = path.join(stageDir, 'antigravity-oauth-token.deadbeef00000001.tmp')
    const stagedPayload = credential('abandoned-stage')
    await writeFile(heldPath, stagedPayload, { mode: 0o600 })
    await writeFile(tmpPath, credential('abandoned-next'), { mode: 0o600 })
    await writeFile(path.join(root, 'antigravity-oauth-token-unified'), unifiedToken, {
      mode: 0o600
    })
    await writeFile(path.join(root, 'antigravity-oauth-token-unified-session'), '', { mode: 0o600 })

    // 1) Secret Service unavailable (null) reads unified file and leaves abandoned stage byte-identical.
    const linuxSpy = vi
      .spyOn(nativeLinuxCredentials, 'readAntigravityLinuxCredential')
      .mockResolvedValue(null)
    expect((await createAntigravityHostCredentialBackend(home).read())?.contents).toBe(unifiedToken)
    expect(readFileSync(heldPath, 'utf8')).toBe(stagedPayload)
    expect(existsSync(tmpPath)).toBe(true)
    expect(existsSync(path.join(root, 'antigravity-oauth-token'))).toBe(false)
    expect(existsSync(path.join(home, '.gemini', 'antigravity-unified-session'))).toBe(false)

    // 2) Missing secret-tool (after gdbus confirmed unlocked collection) falls back to unified file.
    linuxSpy.mockRejectedValue(
      new nativeLinuxCredentials.AntigravityKeyringToolMissingError(
        'secret-tool',
        'secret-tool missing'
      )
    )
    expect((await createAntigravityHostCredentialBackend(home).read())?.contents).toBe(unifiedToken)
    expect(readFileSync(heldPath, 'utf8')).toBe(stagedPayload)

    // 3) Locked keyring MUST throw and never fall back to the token file.
    linuxSpy.mockRejectedValue(new Error('Your Linux keyring is locked'))
    await expect(createAntigravityHostCredentialBackend(home).read()).rejects.toThrow(/locked/)

    // 4) Missing secret-tool with no token file rethrows missing-tool error (never signed out).
    await rm(path.join(root, 'antigravity-oauth-token-unified'))
    linuxSpy.mockRejectedValue(
      new nativeLinuxCredentials.AntigravityKeyringToolMissingError(
        'secret-tool',
        'secret-tool missing'
      )
    )
    await expect(createAntigravityHostCredentialBackend(home).read()).rejects.toBeInstanceOf(
      nativeLinuxCredentials.AntigravityKeyringToolMissingError
    )
    expect(readFileSync(heldPath, 'utf8')).toBe(stagedPayload)
  }
)

it.skipIf(process.platform === 'win32')(
  'keeps read, switch, and chat copy coherent on Linux D-Bus + null keyring + app unified marker + unified token B only (#72761)',
  async () => {
    const unified = (subject: string) =>
      JSON.stringify({ ...JSON.parse(credential(subject)), unified: true })
    const root = path.join(home, '.gemini', 'antigravity-cli')
    const chatHome = path.join(home, 'orca-chat')
    const chatApp = path.join(chatHome, 'antigravity-acp')
    await mkdir(root, { recursive: true })
    await mkdir(chatApp, { recursive: true })
    const tokenB = unified('unified-b')
    const tokenC = unified('unified-c')
    const legacyA = credential('legacy-a')
    await writeFile(path.join(root, 'antigravity-oauth-token-unified'), tokenB, { mode: 0o600 })
    await writeFile(path.join(root, 'antigravity-oauth-token-unified-session'), '', { mode: 0o600 })

    const linuxSpy = vi
      .spyOn(nativeLinuxCredentials, 'readAntigravityLinuxCredential')
      .mockResolvedValue(null)
    const backend = createAntigravityHostCredentialBackend(home)

    // 1) Read + chat copy resolve unified token B and write the chat unified session flag.
    expect((await backend.read())?.contents).toBe(tokenB)
    expect(await copyAgyLoginIntoOrcaHome(chatHome, home, true)).toBe(true)
    expect(readFileSync(path.join(chatApp, 'antigravity-oauth-token-unified'), 'utf8')).toBe(tokenB)
    expect(existsSync(path.join(chatApp, 'antigravity-oauth-token-unified-session'))).toBe(true)
    expect(existsSync(path.join(chatApp, 'antigravity-oauth-token'))).toBe(false)

    // 2) Stale expected conflicts without mutating token B.
    await expect(backend.write(tokenC, credential('stale'))).rejects.toThrow(/changed during/)
    expect(readFileSync(path.join(root, 'antigravity-oauth-token-unified'), 'utf8')).toBe(tokenB)

    // 3) Same-slot switch (unified B -> unified C) verifies against B and updates chat copy.
    await backend.write(tokenC, tokenB)
    expect((await backend.read())?.contents).toBe(tokenC)
    expect(existsSync(path.join(home, '.gemini', 'antigravity-unified-session'))).toBe(false)
    expect(await copyAgyLoginIntoOrcaHome(chatHome, home, true)).toBe(true)
    expect(readFileSync(path.join(chatApp, 'antigravity-oauth-token-unified'), 'utf8')).toBe(tokenC)

    // 4) Locked keyring must report pending and never copy unified or legacy files into chat home.
    linuxSpy.mockRejectedValueOnce(new Error('Your Linux keyring is locked'))
    const lockedChat = path.join(home, 'orca-chat-locked')
    await mkdir(path.join(lockedChat, 'antigravity-acp'), { recursive: true })
    expect(await copyAgyLoginIntoOrcaHome(lockedChat, home, true)).toBe('pending')
    expect(
      existsSync(path.join(lockedChat, 'antigravity-acp', 'antigravity-oauth-token-unified'))
    ).toBe(false)

    // 5) Cross-slot switch (unified C -> legacy A) removes app unified flag and updates chat copy.
    await backend.write(legacyA, tokenC)
    expect((await backend.read())?.contents).toBe(legacyA)
    expect(existsSync(path.join(root, 'antigravity-oauth-token-unified-session'))).toBe(false)
    expect(await copyAgyLoginIntoOrcaHome(chatHome, home, true)).toBe(true)
    expect(readFileSync(path.join(chatApp, 'antigravity-oauth-token'), 'utf8')).toBe(legacyA)
    expect(existsSync(path.join(chatApp, 'antigravity-oauth-token-unified'))).toBe(false)
    expect(existsSync(path.join(chatApp, 'antigravity-oauth-token-unified-session'))).toBe(false)
  }
)

it.skipIf(process.platform === 'win32')(
  'stays on unified B for reads and chat copy when a unified B -> legacy A switch fails before removing the app unified marker (#72761)',
  async () => {
    const unified = (subject: string) =>
      JSON.stringify({ ...JSON.parse(credential(subject)), unified: true })
    const root = path.join(home, '.gemini', 'antigravity-cli')
    const chatHome = path.join(home, 'orca-chat-cancelled')
    const chatApp = path.join(chatHome, 'antigravity-acp')
    const legacyFile = path.join(root, 'antigravity-oauth-token')
    const unifiedFile = path.join(root, 'antigravity-oauth-token-unified')
    const appFlag = path.join(root, 'antigravity-oauth-token-unified-session')
    await mkdir(root, { recursive: true })
    await mkdir(chatApp, { recursive: true })
    const tokenB = unified('unified-b')
    const legacyA = credential('legacy-a')
    await writeFile(unifiedFile, tokenB, { mode: 0o600 })
    await writeFile(appFlag, '', { mode: 0o600 })

    vi.spyOn(nativeLinuxCredentials, 'readAntigravityLinuxCredential').mockResolvedValue(null)
    const backend = createAntigravityHostCredentialBackend(home)

    // 1) Cancellation in beforeWrite (after legacy A is staged, before app unified marker removal).
    const cancelError = await backend
      .write(legacyA, tokenB, () => {
        throw new Error('switch cancelled before marker removal')
      })
      .catch((caught: unknown) => caught)
    expect(cancelError).toBeInstanceOf(Error)
    expect(cancelError).not.toMatchObject({ published: true })
    expect(readFileSync(legacyFile, 'utf8')).toBe(legacyA)
    expect(existsSync(appFlag)).toBe(true)
    expect((await backend.read())?.contents).toBe(tokenB)
    expect(await copyAgyLoginIntoOrcaHome(chatHome, home, true)).toBe(true)
    expect(readFileSync(path.join(chatApp, 'antigravity-oauth-token-unified'), 'utf8')).toBe(tokenB)
    expect(existsSync(path.join(chatApp, 'antigravity-oauth-token-unified-session'))).toBe(true)
    expect(existsSync(path.join(chatApp, 'antigravity-oauth-token'))).toBe(false)

    // 2) Flag removal failure at removeUnifiedSessionFlag (EISDIR on directory marker) also stays on B.
    await rm(appFlag)
    await mkdir(appFlag)
    const rmError = await backend.write(legacyA, tokenB).catch((caught: unknown) => caught)
    expect(rmError).toBeInstanceOf(Error)
    expect(rmError).not.toMatchObject({ published: true })
    expect(existsSync(appFlag)).toBe(true)
    expect((await backend.read())?.contents).toBe(tokenB)
    expect(await copyAgyLoginIntoOrcaHome(chatHome, home, true)).toBe(true)
    expect(readFileSync(path.join(chatApp, 'antigravity-oauth-token-unified'), 'utf8')).toBe(tokenB)
    expect(existsSync(path.join(chatApp, 'antigravity-oauth-token-unified-session'))).toBe(true)
    expect(existsSync(path.join(chatApp, 'antigravity-oauth-token'))).toBe(false)

    // 3) Once the marker is removable, retrying the switch removes it and switches read + copy to legacy A.
    await rm(appFlag, { recursive: true })
    await writeFile(appFlag, '', { mode: 0o600 })
    await backend.write(legacyA, tokenB)
    expect(existsSync(appFlag)).toBe(false)
    expect((await backend.read())?.contents).toBe(legacyA)
    expect(await copyAgyLoginIntoOrcaHome(chatHome, home, true)).toBe(true)
    expect(readFileSync(path.join(chatApp, 'antigravity-oauth-token'), 'utf8')).toBe(legacyA)
    expect(existsSync(path.join(chatApp, 'antigravity-oauth-token-unified'))).toBe(false)
    expect(existsSync(path.join(chatApp, 'antigravity-oauth-token-unified-session'))).toBe(false)
  }
)

it.skipIf(process.platform === 'win32')(
  'recovers pre-commit .held/.tmp crash stages on keyringBypassed Linux reads',
  async () => {
    vi.spyOn(agyGate, 'agyProfileRoutingEnabled').mockReturnValue(false)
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
  'preserves fallback file medium for unified file B -> D and cross-slot B -> A even when unified keyring is populated',
  async () => {
    const unified = (subject: string) =>
      JSON.stringify({ ...JSON.parse(credential(subject)), unified: true })
    const root = path.join(home, '.gemini', 'antigravity-cli')
    const unifiedFile = path.join(root, 'antigravity-oauth-token-unified')
    const appFlag = path.join(root, 'antigravity-oauth-token-unified-session')
    await mkdir(root, { recursive: true })
    const tokenB = unified('unified-b')
    const tokenD = unified('unified-d')
    const tokenE = unified('unified-e')
    const unrelatedX = unified('keyring-x')
    const legacyA = credential('legacy-a')
    await writeFile(unifiedFile, tokenB, { mode: 0o600 })
    await writeFile(appFlag, '', { mode: 0o600 })

    const keyring: Partial<Record<'legacy' | 'unified', string>> = { unified: tokenB }
    vi.spyOn(nativeLinuxCredentials, 'readAntigravityLinuxCredential').mockImplementation(
      async (options) => {
        const raw = keyring[options?.slot ?? 'legacy']
        return raw ? parseAntigravityNativeCredential(raw) : null
      }
    )
    const writeKeyringSpy = vi
      .spyOn(nativeLinuxCredentials, 'writeAntigravityLinuxCredential')
      .mockImplementation(async (contents, beforeWrite, slot = 'legacy') => {
        beforeWrite?.()
        keyring[slot] = contents
      })

    const backend = createAntigravityHostCredentialBackend(home)
    expect((await backend.read())?.contents).toBe(tokenB)

    // Same-slot switch when unified keyring holds identical bytes B must update the unified file.
    await backend.write(tokenD, tokenB)
    expect(writeKeyringSpy).not.toHaveBeenCalled()
    expect(keyring.unified).toBe(tokenB)
    expect(readFileSync(unifiedFile, 'utf8')).toBe(tokenD)
    expect((await backend.read())?.contents).toBe(tokenD)

    // Same-slot switch when unified keyring holds different bytes X must still update the unified file.
    keyring.unified = unrelatedX
    await backend.write(tokenE, tokenD)
    expect(writeKeyringSpy).not.toHaveBeenCalled()
    expect(keyring.unified).toBe(unrelatedX)
    expect(readFileSync(unifiedFile, 'utf8')).toBe(tokenE)
    expect((await backend.read())?.contents).toBe(tokenE)

    // Cross-slot switch from fallback file E -> legacy A writes legacy file without touching keyring.
    await backend.write(legacyA, tokenE)
    expect(writeKeyringSpy).not.toHaveBeenCalled()
    expect(existsSync(appFlag)).toBe(false)
    expect((await backend.read())?.contents).toBe(legacyA)
  }
)

it.skipIf(process.platform === 'win32')(
  'reconciles both desktop and app-data unified markers when switching unified B -> legacy A while preserving cancellation',
  async () => {
    const unified = (subject: string) =>
      JSON.stringify({ ...JSON.parse(credential(subject)), unified: true })
    const root = path.join(home, '.gemini', 'antigravity-cli')
    const desktopFlag = path.join(home, '.gemini', 'antigravity-unified-session')
    const appFlag = path.join(root, 'antigravity-oauth-token-unified-session')
    const unifiedFile = path.join(root, 'antigravity-oauth-token-unified')
    const chatHome = path.join(home, 'orca-chat-both-markers')
    const chatApp = path.join(chatHome, 'antigravity-acp')
    await mkdir(root, { recursive: true })
    await mkdir(chatApp, { recursive: true })
    const tokenB = unified('unified-b')
    const legacyA = credential('legacy-a')
    await writeFile(unifiedFile, tokenB, { mode: 0o600 })
    await writeFile(desktopFlag, '', { mode: 0o600 })
    await writeFile(appFlag, '', { mode: 0o600 })

    vi.spyOn(nativeLinuxCredentials, 'readAntigravityLinuxCredential').mockResolvedValue(null)
    const backend = createAntigravityHostCredentialBackend(home)
    expect((await backend.read())?.contents).toBe(tokenB)

    // 1) Cancellation before publication leaves both markers intact and keeps reads on unified B.
    const cancelError = await backend
      .write(legacyA, tokenB, () => {
        throw new Error('cancelled before flag removal')
      })
      .catch((caught: unknown) => caught)
    expect(cancelError).toBeInstanceOf(Error)
    expect(cancelError).not.toMatchObject({ published: true })
    expect(existsSync(desktopFlag)).toBe(true)
    expect(existsSync(appFlag)).toBe(true)
    expect((await backend.read())?.contents).toBe(tokenB)

    // 2) App-data marker removal failure aborts before removing desktop marker, staying unpublished on B.
    await rm(appFlag)
    await mkdir(appFlag)
    const appFlagError = await backend.write(legacyA, tokenB).catch((caught: unknown) => caught)
    expect(appFlagError).toBeInstanceOf(Error)
    expect(appFlagError).not.toMatchObject({ published: true })
    expect(existsSync(desktopFlag)).toBe(true)
    expect((await backend.read())?.contents).toBe(tokenB)

    // 3) Restoring app-data marker lets publication remove both markers and switch read + copy to A.
    await rm(appFlag, { recursive: true })
    await writeFile(appFlag, '', { mode: 0o600 })
    await backend.write(legacyA, tokenB)
    expect(existsSync(desktopFlag)).toBe(false)
    expect(existsSync(appFlag)).toBe(false)
    expect((await backend.read())?.contents).toBe(legacyA)
    expect(await copyAgyLoginIntoOrcaHome(chatHome, home, true)).toBe(true)
    expect(readFileSync(path.join(chatApp, 'antigravity-oauth-token'), 'utf8')).toBe(legacyA)
    expect(existsSync(path.join(chatApp, 'antigravity-oauth-token-unified'))).toBe(false)
    expect(existsSync(path.join(chatApp, 'antigravity-oauth-token-unified-session'))).toBe(false)
  }
)

it.skipIf(process.platform === 'win32')(
  'returns unreadable/pending in chat copy when Secret Service is locked instead of falling back to legacy',
  async () => {
    const unified = (subject: string) =>
      JSON.stringify({ ...JSON.parse(credential(subject)), unified: true })
    const root = path.join(home, '.gemini', 'antigravity-cli')
    const chatHome = path.join(home, 'orca-chat-locked-slot')
    const chatApp = path.join(chatHome, 'antigravity-acp')
    await mkdir(root, { recursive: true })
    await mkdir(chatApp, { recursive: true })
    const legacyA = credential('legacy-a')
    const tokenB = unified('unified-b')
    await writeFile(path.join(root, 'antigravity-oauth-token'), legacyA, { mode: 0o600 })
    await writeFile(path.join(root, 'antigravity-oauth-token-unified'), tokenB, { mode: 0o600 })
    await writeFile(path.join(root, 'antigravity-oauth-token-unified-session'), '', { mode: 0o600 })

    const linuxSpy = vi
      .spyOn(nativeLinuxCredentials, 'readAntigravityLinuxCredential')
      .mockRejectedValue(new Error('Your Linux keyring is locked'))

    // Locked keyring returns unreadable and chat copy stays pending without copying legacy or unified.
    expect(
      await resolveAgyCopySlot({ userHome: home, keyringBypassed: false, env: process.env })
    ).toEqual({ slot: 'unreadable', needsFlag: false })
    expect(await copyAgyLoginIntoOrcaHome(chatHome, home, true)).toBe('pending')
    expect(existsSync(path.join(chatApp, 'antigravity-oauth-token'))).toBe(false)
    expect(existsSync(path.join(chatApp, 'antigravity-oauth-token-unified'))).toBe(false)

    // Any other non-secret-tool keyring error also returns unreadable/pending.
    linuxSpy.mockRejectedValue(new Error('gdbus timed out'))
    expect(
      await resolveAgyCopySlot({ userHome: home, keyringBypassed: false, env: process.env })
    ).toEqual({ slot: 'unreadable', needsFlag: false })
    expect(await copyAgyLoginIntoOrcaHome(chatHome, home, true)).toBe('pending')

    // Missing secret-tool continues to fall back to the unified token file with the session flag.
    linuxSpy.mockRejectedValue(
      new nativeLinuxCredentials.AntigravityKeyringToolMissingError(
        'secret-tool',
        'secret-tool missing'
      )
    )
    expect(
      await resolveAgyCopySlot({ userHome: home, keyringBypassed: false, env: process.env })
    ).toEqual({ slot: 'unified', needsFlag: true })
    expect(await copyAgyLoginIntoOrcaHome(chatHome, home, true)).toBe(true)
    expect(readFileSync(path.join(chatApp, 'antigravity-oauth-token-unified'), 'utf8')).toBe(tokenB)
    expect(existsSync(path.join(chatApp, 'antigravity-oauth-token-unified-session'))).toBe(true)
    expect(existsSync(path.join(chatApp, 'antigravity-oauth-token'))).toBe(false)
  }
)

it.skipIf(process.platform === 'win32')(
  'keeps legacy A selected on a cancelled legacy A -> unified B switch with or without an app-data unified marker',
  async () => {
    const unified = (subject: string) =>
      JSON.stringify({ ...JSON.parse(credential(subject)), unified: true })
    const legacyA = credential('legacy-a')
    const tokenB = unified('unified-b')
    vi.spyOn(nativeLinuxCredentials, 'readAntigravityLinuxCredential').mockResolvedValue(null)

    for (const withAppMarker of [true, false]) {
      const caseHome = await mkdtemp(path.join(tmpdir(), 'agy-cancel-unified-'))
      try {
        const root = path.join(caseHome, '.gemini', 'antigravity-cli')
        const desktopFlag = path.join(caseHome, '.gemini', 'antigravity-unified-session')
        const appFlag = path.join(root, 'antigravity-oauth-token-unified-session')
        const unifiedFile = path.join(root, 'antigravity-oauth-token-unified')
        const chatHome = path.join(caseHome, 'orca-chat')
        const chatApp = path.join(chatHome, 'antigravity-acp')
        await mkdir(root, { recursive: true })
        await mkdir(chatApp, { recursive: true })
        await writeFile(path.join(root, 'antigravity-oauth-token'), legacyA, { mode: 0o600 })
        if (withAppMarker) {
          await writeFile(appFlag, '', { mode: 0o600 })
        }

        const backend = createAntigravityHostCredentialBackend(caseHome)
        expect((await backend.read())?.contents).toBe(legacyA)

        const cancelError = await backend
          .write(tokenB, legacyA, () => {
            throw new Error('switch cancelled before publish')
          })
          .catch((caught: unknown) => caught)
        expect(cancelError).toBeInstanceOf(Error)
        expect(cancelError).not.toMatchObject({ published: true })
        expect(existsSync(desktopFlag)).toBe(false)
        expect(existsSync(appFlag)).toBe(withAppMarker)
        if (withAppMarker) {
          expect(existsSync(unifiedFile)).toBe(false)
        }
        expect((await backend.read())?.contents).toBe(legacyA)
        expect(
          await resolveAgyCopySlot({ userHome: caseHome, keyringBypassed: false, env: process.env })
        ).toEqual({ slot: 'legacy', needsFlag: false })
        expect(await copyAgyLoginIntoOrcaHome(chatHome, caseHome, true)).toBe(true)
        expect(readFileSync(path.join(chatApp, 'antigravity-oauth-token'), 'utf8')).toBe(legacyA)
        expect(existsSync(path.join(chatApp, 'antigravity-oauth-token-unified'))).toBe(false)
        expect(existsSync(path.join(chatApp, 'antigravity-oauth-token-unified-session'))).toBe(
          false
        )

        // Retrying without cancellation publishes unified B cleanly for reads and chat copies.
        await backend.write(tokenB, legacyA)
        expect(existsSync(desktopFlag)).toBe(true)
        expect((await backend.read())?.contents).toBe(tokenB)
        expect(
          await resolveAgyCopySlot({ userHome: caseHome, keyringBypassed: false, env: process.env })
        ).toEqual({ slot: 'unified', needsFlag: false })
        expect(await copyAgyLoginIntoOrcaHome(chatHome, caseHome, true)).toBe(true)
        expect(readFileSync(path.join(chatApp, 'antigravity-oauth-token-unified'), 'utf8')).toBe(
          tokenB
        )
        expect(existsSync(path.join(chatApp, 'antigravity-oauth-token'))).toBe(false)
      } finally {
        await rm(caseHome, { recursive: true, force: true })
      }
    }
  }
)

it.skipIf(process.platform === 'win32')(
  'skips beforeWrite when guarded unified file preparation fails and invokes it once at publication',
  async () => {
    const unified = (subject: string) =>
      JSON.stringify({ ...JSON.parse(credential(subject)), unified: true })
    const root = path.join(home, '.gemini', 'antigravity-cli')
    const desktopFlag = path.join(home, '.gemini', 'antigravity-unified-session')
    const appFlag = path.join(root, 'antigravity-oauth-token-unified-session')
    const unifiedFile = path.join(root, 'antigravity-oauth-token-unified')
    const stageDir = path.join(root, '.orca-credential-switch')
    await mkdir(root, { recursive: true })
    const legacyA = credential('legacy-a')
    const tokenB = unified('unified-b')
    await writeFile(path.join(root, 'antigravity-oauth-token'), legacyA, { mode: 0o600 })
    await writeFile(appFlag, '', { mode: 0o600 })
    // Block staging preparation with a non-directory entry at the stage path.
    await writeFile(stageDir, 'blocked', { mode: 0o600 })
    vi.spyOn(nativeLinuxCredentials, 'readAntigravityLinuxCredential').mockResolvedValue(null)

    const backend = createAntigravityHostCredentialBackend(home)
    const beforeWrite = vi.fn()
    const prepError = await backend
      .write(tokenB, legacyA, beforeWrite)
      .catch((caught: unknown) => caught)

    expect(prepError).toBeInstanceOf(Error)
    expect(prepError).not.toMatchObject({ published: true })
    expect(beforeWrite).not.toHaveBeenCalled()
    expect(existsSync(unifiedFile)).toBe(false)
    expect(existsSync(desktopFlag)).toBe(false)
    expect((await backend.read())?.contents).toBe(legacyA)

    // Once staging can proceed, beforeWrite runs once immediately before canonical token publication.
    await rm(stageDir)
    const atPublish: [boolean, boolean][] = []
    const publishGuard = vi.fn(() => {
      atPublish.push([existsSync(unifiedFile), existsSync(desktopFlag)])
    })
    await backend.write(tokenB, legacyA, publishGuard)

    expect(publishGuard).toHaveBeenCalledTimes(1)
    expect(atPublish).toEqual([[false, false]])
    expect(readFileSync(unifiedFile, 'utf8')).toBe(tokenB)
    expect(existsSync(desktopFlag)).toBe(true)
    expect((await backend.read())?.contents).toBe(tokenB)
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
