import { afterEach, expect, it, vi } from 'vitest'
import { realpath, rm, writeFile } from 'node:fs/promises'
import { join, sep } from 'node:path'
import * as os from 'node:os'
import * as bounded from '../../../shared/file-content/node-bounded-file-reader'
import * as registry from '../../windows/windows-native-registry'
import * as system from './codex-system-config-path'
import * as paths from './codex-system-requirements-path'
import * as preferences from './macos-managed-preferences'
import { codexSettingsOverrideAccount } from './codex-settings-account-access'
import { readAgentAccessFile } from './agent-access-settings-reader'
import { accountAccessConfigFixture } from './account-access-config.test-fixture'
import { verifiedLaunchAccount } from './project-agent-access'

vi.mock('./agent-access-settings-reader', () => ({ readAgentAccessFile: vi.fn() }))
afterEach(() => vi.restoreAllMocks())

it('does not certify file auth through an unresolved legacy managed profile', async () => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')
  vi.spyOn(paths, 'codexSystemRequirementsPaths').mockResolvedValue([
    '/etc/codex/requirements.toml'
  ])
  let legacy = 'profile="managed"\n[profiles.managed]\nmodel_provider="custom"'
  vi.mocked(readAgentAccessFile).mockImplementation(async (file) => {
    if (file === '/etc/codex/managed_config.toml') {
      return legacy
    }
    throw Object.assign(new Error('synthetic absent settings'), { code: 'ENOENT' })
  })
  const read = () =>
    codexSettingsOverrideAccount({ CODEX_HOME: '/synthetic/account' }, [
      '-c',
      'cli_auth_credentials_store=file'
    ])
  await expect(read()).resolves.toBe(true)
  legacy = 'cli_auth_credentials_store="keyring"'
  await expect(read()).resolves.toBe(true)
  legacy = ''
  await expect(read()).resolves.toBe(false)
})

it('checks default, registry-selected and legacy Windows requirements without trusting launch paths', async () => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
  vi.spyOn(system, 'codexSystemConfigPath').mockResolvedValue(
    'D:\\Trusted\\OpenAI\\Codex\\config.toml'
  )
  const file = 'E:\\Administrator\\requirements.toml'
  const defaults = 'D:\\Trusted\\OpenAI\\Codex\\requirements.toml'
  const home = 'C:\\synthetic\\account'
  const files = new Map<string, string>()
  let values: Record<string, registry.WindowsNativeRegistryValue | undefined> | null | undefined =
    null
  let unreadable = false
  vi.spyOn(registry, 'loadWindowsNativeRegistry').mockReturnValue({
    HK: { LM: 1, CU: 2 },
    getRegistryKey: (hive, path) => {
      if (unreadable) {
        throw new Error('synthetic inaccessible registry')
      }
      return hive === 1 && path === 'SOFTWARE\\Policies\\OpenAI\\Codex' ? values : null
    }
  })
  vi.mocked(readAgentAccessFile).mockImplementation(async (path) => {
    if (files.has(path)) {
      return files.get(path)!
    }
    throw Object.assign(new Error('synthetic absent settings'), { code: 'ENOENT' })
  })
  const read = () =>
    codexSettingsOverrideAccount({ CODEX_HOME: home, ProgramData: 'C:\\untrusted-launch-value' }, [
      '-c',
      'cli_auth_credentials_store=file'
    ])
  await expect(read()).resolves.toBe(false)
  values = { rEqUiReMeNtSpAtH: { type: 1, value: file } }
  files.set(file, 'cli_auth_credentials_store="keyring"')
  await expect(read()).resolves.toBe(true)
  files.set(file, 'cli_auth_credentials_store="file"')
  await expect(read()).resolves.toBe(false)
  files.set(defaults, 'cli_auth_credentials_store="auto"')
  await expect(read()).resolves.toBe(true)
  files.delete(defaults)
  files.set(join(home, 'managed_config.toml'), 'cli_auth_credentials_store="keyring"')
  await expect(read()).resolves.toBe(true)
  files.delete(join(home, 'managed_config.toml'))
  values = { RequirementsPath: { type: 1, value: 'relative.toml' } }
  await expect(read()).resolves.toBe(true)
  values = { RequirementsPath: { type: 4, value: 1 } }
  await expect(read()).resolves.toBe(true)
  values = undefined
  await expect(read()).resolves.toBe(true)
  values = null
  unreadable = true
  await expect(read()).resolves.toBe(true)
})

it('refuses a stalled Windows requirements read even when it completes or rejects after the deadline', async () => {
  vi.useFakeTimers()
  try {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    const share = '\\\\synthetic.invalid\\policy\\requirements.toml'
    vi.spyOn(paths, 'codexSystemRequirementsPaths').mockResolvedValue([share])
    let pending = Promise.withResolvers<string>()
    vi.mocked(readAgentAccessFile).mockImplementation((path) =>
      path === share
        ? pending.promise
        : Promise.reject(Object.assign(new Error('synthetic absent settings'), { code: 'ENOENT' }))
    )
    const read = () =>
      codexSettingsOverrideAccount({ CODEX_HOME: 'C:\\synthetic\\account' }, [
        '-c',
        'cli_auth_credentials_store=file'
      ])
    const completedLate = read()
    await vi.advanceTimersByTimeAsync(4_000)
    await expect(completedLate).resolves.toBe(true)
    pending.resolve('cli_auth_credentials_store="file"')
    await pending.promise
    await expect(completedLate).resolves.toBe(true)
    pending = Promise.withResolvers<string>()
    const rejectedLate = read()
    await vi.advanceTimersByTimeAsync(4_000)
    await expect(rejectedLate).resolves.toBe(true)
    pending.reject(new Error('synthetic share failed after the deadline'))
    await pending.promise.catch(() => undefined)
    await expect(rejectedLate).resolves.toBe(true)
  } finally {
    vi.useRealTimers()
  }
})

it.runIf(process.platform === 'darwin')(
  'refuses managed macOS credential stores and unreadable or malformed managed preferences',
  async () => {
    const f = await accountAccessConfigFixture()
    try {
      vi.mocked(preferences.macosManagedPreferences).mockRestore()
      vi.spyOn(os, 'userInfo').mockReturnValue({
        username: 'synthetic',
        uid: 1,
        gid: 1,
        homedir: f.root,
        shell: null
      })
      const actualRead = bounded.readNodeFileWithinLimit
      const machine = join(f.root, 'machine.plist')
      const user = join(f.root, 'user.plist')
      const canonicalRoot = await realpath(f.root)
      const managedFiles = new Map([
        ['/Library/Managed Preferences/com.openai.codex.plist', machine],
        ['/Library/Managed Preferences/synthetic/com.openai.codex.plist', user]
      ])
      const unexpectedPaths: string[] = []
      let unreadable = false
      vi.spyOn(bounded, 'readNodeFileWithinLimit').mockImplementation((file, limit, options) => {
        const target = managedFiles.get(file)
        if (target) {
          if (unreadable) {
            return Promise.reject(
              Object.assign(new Error('synthetic denied plist'), { code: 'EACCES' })
            )
          }
          return actualRead(target, limit, options)
        }
        if (![f.root, canonicalRoot].some((root) => file.startsWith(root + sep))) {
          unexpectedPaths.push(file)
          return Promise.reject(new Error('unexpected path outside the synthetic settings'))
        }
        return actualRead(file, limit, options)
      })
      const plist = (key: string, encoded: string) =>
        `<plist version="1.0"><dict><key>${key}</key><string>${encoded}</string></dict></plist>`
      const encode = (text: string) => Buffer.from(text).toString('base64')
      const verify = () =>
        verifiedLaunchAccount(f.store, 'codex', f.env, f.cwd, [
          '-c',
          'cli_auth_credentials_store=file'
        ])
      await expect(verify()).resolves.toBe('codex-saved')
      await writeFile(
        machine,
        plist('requirements_toml_base64', encode('cli_auth_credentials_store="keyring"'))
      )
      await expect(verify()).resolves.toBeUndefined()
      await writeFile(
        machine,
        plist('requirements_toml_base64', encode('cli_auth_credentials_store="file"'))
      )
      await expect(verify()).resolves.toBe('codex-saved')
      await writeFile(user, plist('config_toml_base64', encode('model_provider="custom"')))
      await expect(verify()).resolves.toBeUndefined()
      await writeFile(user, plist('requirements_toml_base64', 'invalid-base64'))
      await expect(verify()).resolves.toBeUndefined()
      await writeFile(user, plist('requirements_toml_base64', encode('[')))
      await expect(verify()).resolves.toBeUndefined()
      await writeFile(
        user,
        plist('requirements_toml_base64', Buffer.from([255]).toString('base64'))
      )
      await expect(verify()).resolves.toBeUndefined()
      await writeFile(user, 'invalid plist')
      await expect(verify()).resolves.toBeUndefined()
      await rm(user)
      unreadable = true
      await expect(verify()).resolves.toBeUndefined()
      expect(unexpectedPaths).toEqual([])
    } finally {
      await f.dispose()
    }
  }
)
