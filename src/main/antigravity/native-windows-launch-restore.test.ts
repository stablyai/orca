import { afterEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AppEnvironment } from '../../shared/app-lifecycle/app-environment'
import {
  createFakeWindowsSecurity,
  FAKE_USER_SID
} from '../../shared/secure-storage/windows-security-addon.test-fixture'
import { hardenedDaclSddl } from '../../shared/secure-storage/windows-secure-dacl'
import { credential, refreshedWithoutIdToken } from './native-account-test-fixtures'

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

async function setupWindowsRestoreHarness() {
  vi.resetModules()
  dir = mkdtempSync(join(tmpdir(), 'orca-agy-win-restore-'))
  const homeDir = join(dir, 'home')
  vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
  for (const key of ['SSH_TTY', 'SSH_CLIENT', 'SSH_CONNECTION', 'WSL_DISTRO_NAME', 'WSL_INTEROP']) {
    vi.stubEnv(key, '')
  }
  vi.stubEnv('USERPROFILE', homeDir)
  // Dynamic imports keep Windows singletons and AGY_HOST_SELECTION isolated inside bun-shared.
  const [
    agyGate,
    { setAppEnvironment },
    { setSecretStore },
    { setWindowsSecurityForTests },
    { AGY_HOST_SELECTION },
    { getAntigravityAccountService, getAntigravityAccountVaultPath },
    { prepareAntigravityAccountForLaunch, restoreSelectedAntigravityAccount },
    { createAntigravityWindowsCredentialBackend }
  ] = await Promise.all([
    import('../../shared/shell/launch/agents/agy-shell-function'),
    import('../../shared/app-lifecycle/app-environment'),
    import('../../shared/secure-storage/secret-store'),
    import('../../shared/secure-storage/windows-security-addon'),
    import('./agy-account-selection'),
    import('./native-account-host'),
    import('./native-account-launch'),
    import('./native-windows-credentials')
  ])
  vi.spyOn(agyGate, 'agyProfileRoutingEnabled').mockReturnValue(false)
  const fakeSecurity = createFakeWindowsSecurity()
  const rawRead = fakeSecurity.readGenericCredential
  const rawWrite = fakeSecurity.writeGenericCredential
  const readNative = (): string | null => {
    const bytes = rawRead('gemini:antigravity')
    return bytes ? new TextDecoder().decode(bytes) : null
  }
  const writeNative = (contents: string): void => {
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
  // FakeWindowsSecurity stores DACLs per path and does not follow fs.rename from atomic staging.
  fakeSecurity.dacls.set(getAntigravityAccountVaultPath(), hardenedDaclSddl(FAKE_USER_SID, false))

  return {
    dir,
    homeDir,
    fakeSecurity,
    rawRead,
    rawWrite,
    readNative,
    writeNative,
    AGY_HOST_SELECTION,
    getAntigravityAccountService,
    prepareAntigravityAccountForLaunch,
    restoreSelectedAntigravityAccount,
    createAntigravityWindowsCredentialBackend,
    setWindowsSecurityForTests
  }
}

it('restores the selected Windows agy account across PTY, chat, and exit-time restores after an older agy refreshes over it', async () => {
  const {
    dir: testDir,
    readNative,
    writeNative,
    AGY_HOST_SELECTION,
    getAntigravityAccountService,
    prepareAntigravityAccountForLaunch,
    restoreSelectedAntigravityAccount
  } = await setupWindowsRestoreHarness()

  const service = await getAntigravityAccountService({ runtime: 'host' })
  writeNative(credential('a', 1))
  const a = (await service.addCurrentAccount()).activeAccountId!
  // Typed Windows credential payload verifies launch preflight uses the Windows snapshot parser.
  const bIdToken = JSON.stringify(
    `e30.${Buffer.from(
      JSON.stringify({
        iss: 'https://accounts.google.com',
        sub: 'b',
        email: 'b@example.invalid',
        email_verified: true,
        iat: 2
      })
    ).toString('base64url')}.synthetic`
  )
  const bTyped = `{"AUTH_METHOD":"consumer","ID_TOKEN":${bIdToken},"TOKEN":{"ACCESS_TOKEN":"synthetic-2","REFRESH_TOKEN":"refresh-2","EXPIRY":"2030-01-01T00:00:02Z"}}`
  writeNative(bTyped)
  const b = (await service.addCurrentAccount()).activeAccountId!
  const selected = await service.selectAccount(b)
  expect(selected.restoresSelectionAtLaunch).toBe(true)

  // An older lingering agy.EXE on account A refreshes its token and overwrites gemini:antigravity.
  // Call prepareAntigravityAccountForLaunch BEFORE listAccounts so launch itself proves capture + restore.
  const disposeLingeringA = AGY_HOST_SELECTION.track(a)
  const refreshedA = refreshedWithoutIdToken(3, 'refresh-1')
  writeNative(refreshedA)
  expect(await prepareAntigravityAccountForLaunch({ command: 'agy.EXE' })).toBe(b)
  expect(readNative()).toBe(bTyped)
  // Switching back to A proves prepareAntigravityAccountForLaunch saved A's refreshed token first.
  await service.selectAccount(a)
  expect(readNative()).toBe(refreshedA)
  await service.selectAccount(b)

  // While drifted to A, listAccounts advertises restoresSelectionAtLaunch and selecting A reports a switch.
  const refreshedA2 = refreshedWithoutIdToken(4, 'refresh-1')
  writeNative(refreshedA2)
  expect(await service.listAccounts()).toMatchObject({
    activeAccountId: a,
    selectedAccountId: b,
    restoresSelectionAtLaunch: true
  })
  const switched = vi.fn()
  await service.selectAccount(a, switched)
  expect(switched).toHaveBeenCalledExactlyOnceWith(b)
  await service.selectAccount(b)

  // Chat / listing launch also restores B instead of latching onto drifted A.
  const refreshedA3 = refreshedWithoutIdToken(5, 'refresh-1')
  writeNative(refreshedA3)
  expect(await restoreSelectedAntigravityAccount({})).toEqual({ key: b, target: b })
  expect(readNative()).toBe(bTyped)

  // Inherited process.env.AGY_ADC_AUTH=1 skips restore only when the child keeps it; a Google-login
  // launch that strips AGY_ADC_AUTH via envToDelete still restores the selected account.
  vi.stubEnv('AGY_ADC_AUTH', '1')
  writeNative(refreshedA3)
  expect(await restoreSelectedAntigravityAccount({})).toEqual({ foreign: true })
  expect(readNative()).toBe(refreshedA3)
  expect(await restoreSelectedAntigravityAccount({}, ['AGY_ADC_AUTH'])).toEqual({
    key: b,
    target: b
  })
  expect(readNative()).toBe(bTyped)
  writeNative(refreshedA3)
  expect(
    await prepareAntigravityAccountForLaunch({ command: 'agy.EXE', envToDelete: ['agy_adc_auth'] })
  ).toBe(b)
  expect(readNative()).toBe(bTyped)
  vi.stubEnv('AGY_ADC_AUTH', '')

  // Mixed-case Windows UserProfile override is treated as foreign without touching gemini:antigravity.
  writeNative(refreshedA3)
  expect(
    await restoreSelectedAntigravityAccount({ UserProfile: join(testDir, 'other-home') })
  ).toEqual({ foreign: true })
  expect(readNative()).toBe(refreshedA3)

  // Exit of the last old-account agy process restores B quietly on Windows.
  disposeLingeringA()
  await vi.waitFor(() => expect(AGY_HOST_SELECTION.mayHaveDrifted(a)).toBe(false))
  await service.settled()
  expect(readNative()).toBe(bTyped)

  // Once no old A process can drift, an external switch back to saved A is adopted instead of overwritten.
  writeNative(refreshedA3)
  expect((await service.listAccounts()).restoresSelectionAtLaunch).toBeUndefined()
  expect(await restoreSelectedAntigravityAccount({})).toEqual({ key: a, target: a })
  expect(readNative()).toBe(refreshedA3)
  expect(AGY_HOST_SELECTION.current()).toBe(a)
  await service.selectAccount(b)

  // An identified unsaved external sign-in is auto-saved and launched without overwriting native,
  // while an unidentified external sign-in is still refused (and gcloud AGY_ADC_AUTH=1 is never blocked).
  const unsaved = credential('c', 6)
  writeNative(unsaved)
  const c = await prepareAntigravityAccountForLaunch({ command: 'agy.EXE' })
  expect(c).toBeTruthy()
  expect(c).not.toBe(b)
  expect(readNative()).toBe(unsaved)
  expect(await service.listAccounts()).toMatchObject({
    activeAccountId: c,
    selectedAccountId: c,
    accounts: [
      { id: a, subject: 'a' },
      { id: b, subject: 'b' },
      { id: c, subject: 'c' }
    ]
  })
  // Chat launch also auto-saves an identified unsaved login and updates AGY_HOST_SELECTION.
  const unsavedD = credential('d', 7)
  writeNative(unsavedD)
  const chatLogin = await restoreSelectedAntigravityAccount({})
  expect('foreign' in chatLogin).toBe(false)
  if (!('foreign' in chatLogin)) {
    expect(chatLogin.failure).toBeUndefined()
    expect(chatLogin.key).toBe(chatLogin.target)
    expect(chatLogin.key).not.toBe(c)
    expect(AGY_HOST_SELECTION.current()).toBe(chatLogin.key)
  }
  expect(readNative()).toBe(unsavedD)
  const unidentified = JSON.stringify({
    auth_method: 'consumer',
    token: {
      access_token: 'synthetic-7',
      refresh_token: 'refresh-unknown',
      expiry: '2020-01-01T00:00:00Z'
    }
  })
  writeNative(unidentified)
  await expect(prepareAntigravityAccountForLaunch({ command: 'agy.EXE' })).rejects.toThrow(
    'native Antigravity account changed'
  )
  expect(
    await prepareAntigravityAccountForLaunch({ command: 'agy.EXE', env: { AGY_ADC_AUTH: '1' } })
  ).toBeUndefined()
  expect(readNative()).toBe(unidentified)
})

it('preserves a concurrent standalone Windows sign-in across direct writes and automatic restores', async () => {
  const {
    homeDir,
    fakeSecurity,
    rawWrite,
    readNative,
    writeNative,
    AGY_HOST_SELECTION,
    getAntigravityAccountService,
    prepareAntigravityAccountForLaunch,
    restoreSelectedAntigravityAccount,
    createAntigravityWindowsCredentialBackend
  } = await setupWindowsRestoreHarness()

  const a = credential('a', 1)
  const b = credential('b', 2)
  const standaloneC = credential('c', 3)
  const backend = createAntigravityWindowsCredentialBackend(homeDir, () => false)

  // Intercept publish-time CAS to simulate standalone agy.EXE writing unsaved login C immediately before CredWriteW.
  const rawCas = fakeSecurity.compareAndWriteGenericCredential
  let injectBeforeCas: string | null = null
  let casCalls = 0
  fakeSecurity.compareAndWriteGenericCredential = (target, user, bytes, expected) => {
    casCalls += 1
    if (injectBeforeCas !== null) {
      const injected = injectBeforeCas
      injectBeforeCas = null
      rawWrite(target, 'antigravity', Buffer.from(injected))
    }
    return rawCas(target, user, bytes, expected)
  }

  // 1. Direct backend.write(B, null) with empty slot: standalone C arriving before native CAS is preserved.
  injectBeforeCas = standaloneC
  await expect(backend.write(b, null)).rejects.toThrow(
    'The native Antigravity credential changed during selection; refresh before retrying.'
  )
  expect(readNative()).toBe(standaloneC)

  // 2. Direct backend.write(B, A) with non-null expected: standalone C arriving before native CAS is preserved.
  writeNative(a)
  injectBeforeCas = standaloneC
  await expect(backend.write(b, a)).rejects.toThrow(
    'The native Antigravity credential changed during selection; refresh before retrying.'
  )
  expect(readNative()).toBe(standaloneC)

  // 3. Automatic Windows restore paths (PTY launch, chat/listing, PTY exit) preserve standalone C.
  const service = await getAntigravityAccountService({ runtime: 'host' })
  writeNative(a)
  const accountA = (await service.addCurrentAccount()).activeAccountId!
  writeNative(b)
  const accountB = (await service.addCurrentAccount()).activeAccountId!
  await service.selectAccount(accountB)

  const refreshedA = refreshedWithoutIdToken(4, 'refresh-1')
  const disposeOld = AGY_HOST_SELECTION.track(accountA)

  // 3a. PTY launch restore.
  writeNative(refreshedA)
  injectBeforeCas = standaloneC
  await expect(prepareAntigravityAccountForLaunch({ command: 'agy.EXE' })).rejects.toThrow(
    'The native Antigravity credential changed during selection; refresh before retrying.'
  )
  expect(readNative()).toBe(standaloneC)

  // 3b. Chat / listing restore.
  writeNative(refreshedA)
  injectBeforeCas = standaloneC
  expect(await restoreSelectedAntigravityAccount({})).toEqual({
    key: '?',
    target: accountB,
    failure: 'The native Antigravity credential changed during selection; refresh before retrying.'
  })
  expect(readNative()).toBe(standaloneC)

  // 3c. Old-account PTY exit restore.
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  writeNative(refreshedA)
  const casBeforeExit = casCalls
  injectBeforeCas = standaloneC
  disposeOld()
  await vi.waitFor(() => {
    expect(casCalls).toBe(casBeforeExit + 1)
    expect(warn).toHaveBeenCalledWith(
      "[antigravity] the selected account wasn't put back:",
      expect.any(Error)
    )
  })
  expect(readNative()).toBe(standaloneC)
})

it('fails closed without blind writeGenericCredential when a stale addon lacks compareAndWriteGenericCredential', async () => {
  const {
    homeDir,
    fakeSecurity,
    readNative,
    writeNative,
    createAntigravityWindowsCredentialBackend,
    setWindowsSecurityForTests
  } = await setupWindowsRestoreHarness()

  const a = credential('a', 1)
  const b = credential('b', 2)
  writeNative(a)

  const blindWrite = vi.fn(fakeSecurity.writeGenericCredential)
  fakeSecurity.writeGenericCredential = blindWrite
  fakeSecurity.hasNativeExport = (name) => name !== 'compareAndWriteGenericCredential'
  setWindowsSecurityForTests(fakeSecurity)

  const backend = createAntigravityWindowsCredentialBackend(homeDir, () => false)
  await expect(backend.write(b, a)).rejects.toThrow(
    'The Antigravity Windows credential store could not be updated safely.'
  )
  expect(blindWrite).not.toHaveBeenCalled()
  expect(readNative()).toBe(a)
})

it('supports raw staged .node bindings without index.js hasNativeExport (orcad) and fails closed when CAS export is missing', async () => {
  const {
    homeDir,
    fakeSecurity,
    readNative,
    writeNative,
    createAntigravityWindowsCredentialBackend,
    setWindowsSecurityForTests
  } = await setupWindowsRestoreHarness()

  const a = credential('a', 1)
  const b = credential('b', 2)
  writeNative(a)

  // Orcad loads windows-security.node directly, which has no index.js hasNativeExport wrapper.
  const { hasNativeExport: _omitWrapper, ...rawBinding } = fakeSecurity
  setWindowsSecurityForTests(rawBinding)
  const backend = createAntigravityWindowsCredentialBackend(homeDir, () => false)
  await backend.write(b, a)
  expect(readNative()).toBe(b)

  const blindWrite = vi.fn(rawBinding.writeGenericCredential)
  const { compareAndWriteGenericCredential: _omitCas, ...staleRawBinding } = {
    ...rawBinding,
    writeGenericCredential: blindWrite
  }
  setWindowsSecurityForTests(staleRawBinding)
  await expect(backend.write(a, b)).rejects.toThrow(
    'The Antigravity Windows credential store could not be updated safely.'
  )
  expect(blindWrite).not.toHaveBeenCalled()
  expect(readNative()).toBe(b)
})
