import { readFile, realpath } from 'node:fs/promises'
import * as host from '@orca/process-host'
import { codexSettingsOverrideAccount } from './codex-settings-account-access'
import type * as NodeFs from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { accountAccessConfigFixture } from './account-access-config.test-fixture'
import { readAgentAccessFile } from './agent-access-settings-reader'
import { assertPreparedPtyAgentAccess } from './project-agent-access-pty'
import { assertProjectAgentAccess } from './project-agent-access'
import { createDaemonPtyEnvironment } from '../../daemon/pty-subprocess/spawn-environment'
import { buildInheritedLocalPtyEnvironment } from '../../providers/local-pty/local-pty-spawn-environment'
import * as requirements from './codex-system-requirements-path'

vi.mock('./agent-access-settings-reader', () => ({ readAgentAccessFile: vi.fn() }))
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof NodeFs>()
  return { ...fs, realpath: vi.fn(fs.realpath) }
})
const { realpath: resolvePath } = await vi.importActual<typeof NodeFs>('node:fs/promises')

it('uses the Windows system credential store even when launch variables point elsewhere', async () => {
  try {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    const result = { stdout: 'D:\\System Data', stderr: '', code: 0, timedOut: false, signal: null }
    const lookup = vi.spyOn(host, 'runProcess').mockResolvedValue({ ...result, timedOut: true })
    vi.spyOn(requirements, 'codexSystemRequirementsPaths').mockResolvedValue([
      'D:\\System Data\\OpenAI\\Codex\\requirements.toml'
    ])
    let systemConfig = 'cli_auth_credentials_store = "keyring"'
    vi.mocked(readAgentAccessFile).mockImplementation(async (file) =>
      file === 'D:\\System Data\\OpenAI\\Codex\\config.toml' ? systemConfig : ''
    )
    const env = { ProgramData: 'C:\\unrelated', CODEX_HOME: 'C:\\synthetic\\account' }
    await expect(
      codexSettingsOverrideAccount(env, ['-c', 'cli_auth_credentials_store=file'])
    ).resolves.toBe(true)
    lookup.mockResolvedValue(result)
    await expect(codexSettingsOverrideAccount(env)).resolves.toBe(true)
    await expect(
      codexSettingsOverrideAccount(env, ['-c', 'cli_auth_credentials_store=file'])
    ).resolves.toBe(false)
    lookup.mockResolvedValue({ ...result, timedOut: true })
    await expect(codexSettingsOverrideAccount(env)).resolves.toBe(true)
    await expect(
      codexSettingsOverrideAccount(env, ['-c', 'cli_auth_credentials_store=file'])
    ).resolves.toBe(false)
    systemConfig = 'cli_auth_credentials_store="file"'
    await expect(codexSettingsOverrideAccount(env)).resolves.toBe(false)
  } finally {
    vi.restoreAllMocks()
  }
})

it('keeps verified Windows home aliases through canonical projection and both provider deletions', async () => {
  const f = await accountAccessConfigFixture()
  const inherited = process.env
  try {
    process.env = {}
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    const profile = 'C:\\synthetic\\verified-profile'
    vi.mocked(realpath).mockImplementation((file) =>
      resolvePath(file === join(profile, '.codex') ? f.codex : file)
    )
    const auth = await readFile(join(f.codex, 'auth.json'), 'utf8')
    vi.mocked(readAgentAccessFile).mockImplementation((file) =>
      file === join(profile, '.codex', 'auth.json')
        ? Promise.resolve(auth)
        : Promise.reject(Object.assign(new Error('outside synthetic settings'), { code: 'ENOENT' }))
    )
    for (const key of ['HOME', 'USERPROFILE']) {
      process.env = {}
      const checked = await assertPreparedPtyAgentAccess({
        store: f.store,
        cwd: f.cwd,
        agent: 'codex',
        command: 'codex',
        env: key === 'HOME' ? { Home: profile, UserProfile: profile } : { UserProfile: profile },
        envToDelete: [key],
        selectedCodexHomePath: null,
        skipCodexHomeEnv: false,
        stripInheritedOrcaCodexHome: false
      })
      expect(checked?.env.USERPROFILE).toBe(profile)
      expect(checked?.envToDelete).not.toContain(key)
      process.env = {
        Home: 'C:\\synthetic\\daemon-home',
        UserProfile: 'C:\\synthetic\\daemon-home'
      }
      const local = buildInheritedLocalPtyEnvironment(checked?.env, checked?.envToDelete)
      const daemon = createDaemonPtyEnvironment({
        sessionId: 'synthetic',
        cols: 80,
        rows: 24,
        env: checked?.env,
        envToDelete: checked?.envToDelete
      })
      for (const env of [local, daemon]) {
        expect(env.USERPROFILE).toBe(profile)
        expect(env.Home).toBeUndefined()
        expect(env.UserProfile).toBeUndefined()
        await expect(
          assertProjectAgentAccess({
            store: f.store,
            cwd: f.cwd,
            agent: 'codex',
            command: 'codex',
            env
          })
        ).resolves.toBeUndefined()
      }
    }
  } finally {
    process.env = inherited
    vi.restoreAllMocks()
    await f.dispose()
  }
})
