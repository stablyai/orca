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

it('restores the selected Windows agy account across PTY, chat, and exit-time restores after an older agy refreshes over it', async () => {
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
    { setAppEnvironment },
    { setSecretStore },
    { setWindowsSecurityForTests },
    { AGY_HOST_SELECTION },
    { getAntigravityAccountService, getAntigravityAccountVaultPath },
    { prepareAntigravityAccountForLaunch, restoreSelectedAntigravityAccount }
  ] = await Promise.all([
    import('../../shared/app-lifecycle/app-environment'),
    import('../../shared/secure-storage/secret-store'),
    import('../../shared/secure-storage/windows-security-addon'),
    import('./agy-account-selection'),
    import('./native-account-host'),
    import('./native-account-launch')
  ])
  const fakeSecurity = createFakeWindowsSecurity()
  const readNative = (): string | null => {
    const bytes = fakeSecurity.readGenericCredential('gemini:antigravity')
    return bytes ? new TextDecoder().decode(bytes) : null
  }
  const writeNative = (contents: string): void => {
    fakeSecurity.writeGenericCredential('gemini:antigravity', 'antigravity', Buffer.from(contents))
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
  expect(await restoreSelectedAntigravityAccount({ UserProfile: join(dir, 'other-home') })).toEqual(
    { foreign: true }
  )
  expect(readNative()).toBe(refreshedA3)

  // Exit of the last old-account agy process restores B quietly on Windows.
  const disposeOld = AGY_HOST_SELECTION.track(a)
  disposeOld()
  await vi.waitFor(() => expect(readNative()).toBe(bTyped))

  // An unsaved external sign-in is refused on Google-account launch, but gcloud (AGY_ADC_AUTH=1) is not blocked.
  const unsaved = credential('c', 6)
  writeNative(unsaved)
  await expect(prepareAntigravityAccountForLaunch({ command: 'agy.EXE' })).rejects.toThrow(
    'native Antigravity account changed'
  )
  expect(
    await prepareAntigravityAccountForLaunch({ command: 'agy.EXE', env: { AGY_ADC_AUTH: '1' } })
  ).toBeUndefined()
  expect(readNative()).toBe(unsaved)
})
