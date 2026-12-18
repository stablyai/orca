import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { AppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { ANTIGRAVITY_NATIVE_ACCOUNT_CHANGED } from '../../shared/agent-accounts/antigravity/antigravity-launch-messages'
import {
  createFakeWindowsSecurity,
  FAKE_USER_SID
} from '../../shared/secure-storage/windows-security-addon.test-fixture'
import { hardenedDaclSddl } from '../../shared/secure-storage/windows-secure-dacl'
import { credential, refreshedWithoutIdToken } from './native-account-test-fixtures'

const PANE_KEY = 'tab-1:11111111-1111-4111-8111-111111111111'
let dir: string | undefined

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.resetModules()
  if (dir) {
    rmSync(dir, { recursive: true, force: true })
    dir = undefined
  }
})

async function setupFileStoreHost(existingDir?: string) {
  vi.resetModules()
  dir = existingDir ?? mkdtempSync(join(tmpdir(), 'orca-agy-term-file-'))
  const homeDir = join(dir, 'home')
  const tokenPath = join(homeDir, '.gemini', 'antigravity-cli', 'antigravity-oauth-token')
  mkdirSync(dirname(tokenPath), { recursive: true })
  vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')
  vi.stubEnv('HOME', homeDir)
  vi.stubEnv('SSH_CONNECTION', '127.0.0.1 1 127.0.0.1 2')
  vi.stubEnv('AGY_ADC_AUTH', '')

  const [
    { setAppEnvironment },
    { setSecretStore },
    { AGY_HOST_SELECTION },
    { getAntigravityAccountService, getAntigravityAccountVaultPath },
    { antigravityTerminalAccountNotice, prepareAntigravityAccountForTerminalLaunch },
    { agyTerminalIsForeign }
  ] = await Promise.all([
    import('../../shared/app-lifecycle/app-environment'),
    import('../../shared/secure-storage/secret-store'),
    import('./agy-account-selection'),
    import('./native-account-host'),
    import('./native-account-launch'),
    import('./agy-terminal-authority')
  ])

  const secretStore = {
    isEncryptionAvailable: () => true,
    describeProtectionGap: () => null,
    describeSealing: () => ({ kind: 'os-keychain' as const }),
    encryptString: (value: string) =>
      Buffer.from(`sealed:${Buffer.from(value).toString('base64')}`),
    decryptString: (value: Buffer) => Buffer.from(value.toString().slice(7), 'base64').toString()
  }
  setSecretStore(secretStore)
  const environment: AppEnvironment = {
    getPath: (name) => (name === 'home' ? homeDir : join(dir!, 'user-data')),
    getAppPath: () => dir!,
    getVersion: () => '0.0.0',
    isPackaged: () => false,
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics: () => []
  }
  setAppEnvironment(environment)

  const readNative = (): string | null => {
    try {
      return readFileSync(tokenPath, 'utf8')
    } catch {
      return null
    }
  }
  const writeNative = (contents: string | null): void => {
    if (contents === null) {
      rmSync(tokenPath, { force: true })
      return
    }
    mkdirSync(dirname(tokenPath), { recursive: true })
    writeFileSync(tokenPath, contents, { mode: 0o600 })
  }
  const readVault = () =>
    JSON.parse(secretStore.decryptString(readFileSync(getAntigravityAccountVaultPath())))
  const writeVault = (vault: unknown) =>
    writeFileSync(
      getAntigravityAccountVaultPath(),
      secretStore.encryptString(JSON.stringify(vault))
    )

  return {
    dir,
    homeDir,
    readNative,
    writeNative,
    readVault,
    writeVault,
    AGY_HOST_SELECTION,
    getAntigravityAccountService,
    prepareAntigravityAccountForTerminalLaunch,
    antigravityTerminalAccountNotice,
    agyTerminalIsForeign
  }
}

async function setupKeyringHost() {
  vi.resetModules()
  dir = mkdtempSync(join(tmpdir(), 'orca-agy-term-win-'))
  const homeDir = join(dir, 'home')
  vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
  for (const key of ['SSH_TTY', 'SSH_CLIENT', 'SSH_CONNECTION', 'WSL_DISTRO_NAME', 'WSL_INTEROP']) {
    vi.stubEnv(key, '')
  }
  vi.stubEnv('USERPROFILE', homeDir)
  vi.stubEnv('AGY_ADC_AUTH', '')

  const [
    { setAppEnvironment },
    { setSecretStore },
    { setWindowsSecurityForTests },
    { AGY_HOST_SELECTION },
    { getAntigravityAccountService, getAntigravityAccountVaultPath },
    { antigravityTerminalAccountNotice, prepareAntigravityAccountForTerminalLaunch },
    { agyTerminalIsForeign }
  ] = await Promise.all([
    import('../../shared/app-lifecycle/app-environment'),
    import('../../shared/secure-storage/secret-store'),
    import('../../shared/secure-storage/windows-security-addon'),
    import('./agy-account-selection'),
    import('./native-account-host'),
    import('./native-account-launch'),
    import('./agy-terminal-authority')
  ])

  const fakeSecurity = createFakeWindowsSecurity()
  const rawRead = fakeSecurity.readGenericCredential
  const rawWrite = fakeSecurity.writeGenericCredential
  let cleared = false
  fakeSecurity.readGenericCredential = (target) => (cleared ? null : rawRead(target))
  const readNative = (): string | null => {
    const bytes = fakeSecurity.readGenericCredential('gemini:antigravity')
    return bytes ? new TextDecoder().decode(bytes) : null
  }
  const writeNative = (contents: string | null): void => {
    if (contents === null) {
      cleared = true
      return
    }
    cleared = false
    rawWrite('gemini:antigravity', 'antigravity', Buffer.from(contents))
  }
  setWindowsSecurityForTests(fakeSecurity)
  setSecretStore({
    isEncryptionAvailable: () => true,
    describeProtectionGap: () => null,
    describeSealing: () => ({ kind: 'os-keychain' }),
    encryptString: (value) => Buffer.from(`sealed:${Buffer.from(value).toString('base64')}`),
    decryptString: (value) => Buffer.from(value.toString().slice(7), 'base64').toString()
  })
  const environment: AppEnvironment = {
    getPath: (name) => (name === 'home' ? homeDir : join(dir!, 'user-data')),
    getAppPath: () => dir!,
    getVersion: () => '0.0.0',
    isPackaged: () => false,
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics: () => []
  }
  setAppEnvironment(environment)
  fakeSecurity.dacls.set(getAntigravityAccountVaultPath(), hardenedDaclSddl(FAKE_USER_SID, false))

  return {
    dir,
    homeDir,
    readNative,
    writeNative,
    AGY_HOST_SELECTION,
    getAntigravityAccountService,
    prepareAntigravityAccountForTerminalLaunch,
    antigravityTerminalAccountNotice,
    agyTerminalIsForeign
  }
}

describe('prepareAntigravityAccountForTerminalLaunch', () => {
  it('restores selected account when healthy and falls back with a notice instead of throwing across broken native states', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const h = await setupFileStoreHost()
    const service = await h.getAntigravityAccountService({ runtime: 'host' })

    const credA = credential('a', 1)
    const credB = credential('b', 2)
    h.writeNative(credA)
    const a = (await service.addCurrentAccount()).activeAccountId!
    h.writeNative(credB)
    const b = (await service.addCurrentAccount()).activeAccountId!
    await service.selectAccount(a)

    // 1. Healthy drift from a tracked old process on B: best-effort restore puts A back with no notice.
    const disposeOldB = h.AGY_HOST_SELECTION.track(b)
    const refreshedB = refreshedWithoutIdToken(3, 'refresh-2')
    h.writeNative(refreshedB)
    const restored = await h.prepareAntigravityAccountForTerminalLaunch({
      launchAgent: 'antigravity',
      env: { ORCA_PANE_KEY: PANE_KEY }
    })
    expect(restored).toEqual({ key: a, target: a })
    expect(h.antigravityTerminalAccountNotice(restored)).toBeUndefined()
    expect(h.readNative()).toBe(credA)
    expect(await h.agyTerminalIsForeign(PANE_KEY)).toBe(false)
    disposeOldB()
    await vi.waitFor(() => expect(h.AGY_HOST_SELECTION.mayHaveDrifted(b)).toBe(false))
    h.writeNative(refreshedB)
    const adoptedB = await h.prepareAntigravityAccountForTerminalLaunch({
      launchAgent: 'antigravity',
      env: { ORCA_PANE_KEY: PANE_KEY }
    })
    expect([adoptedB, h.antigravityTerminalAccountNotice(adoptedB), h.readNative()]).toEqual([
      { key: b, target: b },
      undefined,
      refreshedB
    ])
    await service.selectAccount(a)

    // 2. Identified unsaved login C: auto-saves C and launches without error or notice.
    const credC = credential('c', 4)
    h.writeNative(credC)
    const autoSaved = await h.prepareAntigravityAccountForTerminalLaunch({
      command: 'agy',
      env: { ORCA_PANE_KEY: PANE_KEY }
    })
    expect(autoSaved).toBeDefined()
    expect(autoSaved && !('foreign' in autoSaved)).toBe(true)
    if (autoSaved && !('foreign' in autoSaved)) {
      expect(autoSaved.failure).toBeUndefined()
      expect(autoSaved.key).toBe(autoSaved.target)
      expect(autoSaved.key).not.toBe(a)
    }
    expect(h.antigravityTerminalAccountNotice(autoSaved)).toBeUndefined()
    expect(h.readNative()).toBe(credC)
    await service.selectAccount(a)

    // 3. Slot signed out: never throws; returns fallback notice naming selected account and marks selection stuck.
    h.writeNative(null)
    const signedOut = await h.prepareAntigravityAccountForTerminalLaunch({
      launchAgent: 'antigravity',
      env: { ORCA_PANE_KEY: PANE_KEY }
    })
    expect(signedOut).toEqual({
      key: '?',
      target: a,
      failure: ANTIGRAVITY_NATIVE_ACCOUNT_CHANGED
    })
    expect(h.antigravityTerminalAccountNotice(signedOut)).toEqual({
      selectedAccount: 'a@example.invalid',
      reason: ANTIGRAVITY_NATIVE_ACCOUNT_CHANGED
    })
    expect(h.readNative()).toBeNull()
    expect(h.AGY_HOST_SELECTION.target()).toBeNull()

    // 4. Unidentified unsaved login (no id_token): never throws; leaves native login intact with notice.
    const unidentified = refreshedWithoutIdToken(5, 'refresh-unknown')
    h.writeNative(unidentified)
    const unknownLogin = await h.prepareAntigravityAccountForTerminalLaunch({
      launchAgent: 'antigravity',
      env: { ORCA_PANE_KEY: PANE_KEY }
    })
    expect(unknownLogin).toEqual({
      key: '?',
      target: a,
      failure: ANTIGRAVITY_NATIVE_ACCOUNT_CHANGED
    })
    expect(h.antigravityTerminalAccountNotice(unknownLogin)).toEqual({
      selectedAccount: 'a@example.invalid',
      reason: ANTIGRAVITY_NATIVE_ACCOUNT_CHANGED
    })
    expect(h.readNative()).toBe(unidentified)

    // 5. Ambiguous saved accounts matching B while A is selected: never throws; notice names actual holder B.
    const vaultWithDup = h.readVault()
    const bEntry = vaultWithDup.accounts.find((entry: { id: string }) => entry.id === b)
    vaultWithDup.accounts.push({ ...bEntry, id: 'dup-b-id' })
    h.writeVault(vaultWithDup)
    h.writeNative(credB)
    const ambiguous = await h.prepareAntigravityAccountForTerminalLaunch({
      launchAgent: 'antigravity',
      env: { ORCA_PANE_KEY: PANE_KEY }
    })
    expect(ambiguous).toEqual({
      key: b,
      target: a,
      failure: ANTIGRAVITY_NATIVE_ACCOUNT_CHANGED
    })
    expect(h.antigravityTerminalAccountNotice(ambiguous)).toEqual({
      selectedAccount: 'a@example.invalid',
      actualAccount: 'b@example.invalid',
      reason: ANTIGRAVITY_NATIVE_ACCOUNT_CHANGED
    })
    expect(h.readNative()).toBe(credB)

    // Remove duplicate entry and verify healthy recovery unblocks AGY_HOST_SELECTION.
    const cleanedVault = h.readVault()
    cleanedVault.accounts = cleanedVault.accounts.filter(
      (entry: { id: string }) => entry.id !== 'dup-b-id'
    )
    h.writeVault(cleanedVault)
    const disposeRecoveryB = h.AGY_HOST_SELECTION.track(b)
    const recovered = await h.prepareAntigravityAccountForTerminalLaunch({
      launchAgent: 'antigravity',
      env: { ORCA_PANE_KEY: PANE_KEY }
    })
    expect(recovered).toEqual({ key: a, target: a })
    expect(h.antigravityTerminalAccountNotice(recovered)).toBeUndefined()
    expect(h.AGY_HOST_SELECTION.target()).toBe(a)
    expect(h.readNative()).toBe(credA)
    disposeRecoveryB()

    // 6. Corrupted/invalid vault (missing selected account id): never throws; surfaces notice instead of aborting spawn.
    const missingSelectedVault = h.readVault()
    missingSelectedVault.selectedAccountId = 'missing-account-id'
    h.writeVault(missingSelectedVault)
    const missingSelected = await h.prepareAntigravityAccountForTerminalLaunch({
      launchAgent: 'antigravity',
      env: { ORCA_PANE_KEY: PANE_KEY }
    })
    expect(missingSelected).toEqual({
      key: '?',
      target: a,
      failure: expect.stringContaining('Antigravity account snapshots could not be read')
    })
    expect(h.antigravityTerminalAccountNotice(missingSelected)).toEqual({
      selectedAccount: 'a@example.invalid',
      reason: expect.stringContaining('Antigravity account snapshots could not be read')
    })

    // 7. Custom HOME or deleted HOME: treated as foreign, never throws, records foreign pane authority.
    const foreignHome = await h.prepareAntigravityAccountForTerminalLaunch({
      launchAgent: 'antigravity',
      env: { ORCA_PANE_KEY: PANE_KEY, HOME: join(h.dir, 'other-home') }
    })
    expect(foreignHome).toEqual({ foreign: true })
    expect(h.antigravityTerminalAccountNotice(foreignHome)).toBeUndefined()
    expect(await h.agyTerminalIsForeign(PANE_KEY)).toBe(true)

    const deletedHome = await h.prepareAntigravityAccountForTerminalLaunch({
      launchAgent: 'antigravity',
      env: { ORCA_PANE_KEY: PANE_KEY },
      envToDelete: ['HOME']
    })
    expect(deletedHome).toEqual({ foreign: true })
    expect(await h.agyTerminalIsForeign(PANE_KEY)).toBe(true)
  })

  it('never fails on SSH or custom-home env vars on a keyring host and marks the pane foreign without touching the host login', async () => {
    const h = await setupKeyringHost()
    const service = await h.getAntigravityAccountService({ runtime: 'host' })

    const credA = credential('a', 1)
    const credB = credential('b', 2)
    h.writeNative(credA)
    const a = (await service.addCurrentAccount()).activeAccountId!
    h.writeNative(credB)
    const b = (await service.addCurrentAccount()).activeAccountId!
    await service.selectAccount(a)

    // Leave B in the native slot with a tracked old process on B to prove foreign launches skip restore.
    const disposeOldB = h.AGY_HOST_SELECTION.track(b)
    h.writeNative(credB)

    const sshLaunch = await h.prepareAntigravityAccountForTerminalLaunch({
      command: 'agy.EXE',
      env: { ORCA_PANE_KEY: PANE_KEY, SSH_CONNECTION: '10.0.0.1 22 10.0.0.2 22' }
    })
    expect(sshLaunch).toEqual({ foreign: true })
    expect(h.antigravityTerminalAccountNotice(sshLaunch)).toBeUndefined()
    expect(await h.agyTerminalIsForeign(PANE_KEY)).toBe(true)
    expect(h.readNative()).toBe(credB)

    const customHomeLaunch = await h.prepareAntigravityAccountForTerminalLaunch({
      command: 'agy.EXE',
      env: { ORCA_PANE_KEY: PANE_KEY, UserProfile: join(h.dir, 'other-profile') }
    })
    expect(customHomeLaunch).toEqual({ foreign: true })
    expect(h.antigravityTerminalAccountNotice(customHomeLaunch)).toBeUndefined()
    expect(await h.agyTerminalIsForeign(PANE_KEY)).toBe(true)
    expect(h.readNative()).toBe(credB)

    // Non-foreign healthy launch still restores A and updates pane authority back to non-foreign.
    const healthyLaunch = await h.prepareAntigravityAccountForTerminalLaunch({
      command: 'agy.EXE',
      env: { ORCA_PANE_KEY: PANE_KEY }
    })
    expect(healthyLaunch).toEqual({ key: a, target: a })
    expect(h.antigravityTerminalAccountNotice(healthyLaunch)).toBeUndefined()
    expect(await h.agyTerminalIsForeign(PANE_KEY)).toBe(false)
    expect(h.readNative()).toBe(credA)
    disposeOldB()

    // Host slot signed out while A is selected: never throws, reports notice.
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    h.writeNative(null)
    const signedOut = await h.prepareAntigravityAccountForTerminalLaunch({
      command: 'agy.EXE',
      env: { ORCA_PANE_KEY: PANE_KEY }
    })
    expect(signedOut).toEqual({
      key: '?',
      target: a,
      failure: ANTIGRAVITY_NATIVE_ACCOUNT_CHANGED
    })
    expect(h.antigravityTerminalAccountNotice(signedOut)).toEqual({
      selectedAccount: 'a@example.invalid',
      reason: ANTIGRAVITY_NATIVE_ACCOUNT_CHANGED
    })

    // Mid-flight selection change during a failing restore must not mark the newly selected account B stuck.
    vi.spyOn(service, 'prepareForLaunch').mockImplementationOnce(async () => {
      h.AGY_HOST_SELECTION.note({
        selectedAccountId: b,
        accounts: [
          { id: a, email: 'a@example.invalid' },
          { id: b, email: 'b@example.invalid' }
        ]
      })
      throw new Error(ANTIGRAVITY_NATIVE_ACCOUNT_CHANGED)
    })
    const midFlight = await h.prepareAntigravityAccountForTerminalLaunch({
      command: 'agy.EXE',
      env: { ORCA_PANE_KEY: PANE_KEY }
    })
    expect(midFlight).toEqual({
      key: '?',
      target: a,
      failure: ANTIGRAVITY_NATIVE_ACCOUNT_CHANGED
    })
    expect(h.AGY_HOST_SELECTION.target()).toBe(b)
    expect(b).toBeTruthy()
  })

  it('persists drifting old-account state across restart so an unverified drift restores once, then future external switches adopt', async () => {
    const h = await setupFileStoreHost()
    const service = await h.getAntigravityAccountService({ runtime: 'host' })
    const [credA, credB] = [credential('a', 1), credential('b', 2)]
    h.writeNative(credA)
    const a = (await service.addCurrentAccount()).activeAccountId!
    h.writeNative(credB)
    const b = (await service.addCurrentAccount()).activeAccountId!
    await service.selectAccount(b)
    h.AGY_HOST_SELECTION.track(b)
    await service.selectAccount(a)
    expect(h.readVault().driftingAccountIds).toEqual([b])
    const refreshedB = refreshedWithoutIdToken(3, 'refresh-2')
    h.writeNative(refreshedB)
    const restarted = await setupFileStoreHost(h.dir)
    const launch = { launchAgent: 'antigravity', env: { ORCA_PANE_KEY: PANE_KEY } } as const
    expect(await restarted.prepareAntigravityAccountForTerminalLaunch(launch)).toEqual({
      key: a,
      target: a
    })
    expect(h.readNative()).toBe(credA)
    await vi.waitFor(() => expect(h.readVault().driftingAccountIds).toBeUndefined())
    expect(restarted.AGY_HOST_SELECTION.mayHaveDrifted(b)).toBe(false)
    h.writeNative(refreshedB)
    expect(await restarted.prepareAntigravityAccountForTerminalLaunch(launch)).toEqual({
      key: b,
      target: b
    })
    expect(h.readNative()).toBe(refreshedB)
  })
})
