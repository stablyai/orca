import { mkdir, realpath, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { accountAccessConfigFixture } from './account-access-config.test-fixture'
import { isolateAccessSettings } from './project-agent-access-settings.test-fixture'
import { verifiedLaunchAccount } from './project-agent-access'
import { readAgentAccessFile } from './agent-access-settings-reader'

// accountAccessConfigFixture calls isolateAccessSettings to delegate in-root files to the real reader.
vi.mock('./agent-access-settings-reader', () => ({ readAgentAccessFile: vi.fn() }))

it('does not reapply a linked account home as a project override after selecting a profile', async () => {
  const f = await accountAccessConfigFixture()
  const verify = (cwd: string) =>
    verifiedLaunchAccount(f.store, 'codex', f.env, cwd, ['--profile', 'work'])
  try {
    const keyring = 'cli_auth_credentials_store="keyring"'
    await writeFile(join(f.codex, 'config.toml'), keyring)
    await writeFile(join(f.codex, 'work.config.toml'), 'cli_auth_credentials_store="file"')
    await symlink(f.codex, join(f.cwd, '.codex'), process.platform === 'win32' ? 'junction' : 'dir')
    await expect(verify(f.cwd)).resolves.toBe('codex-saved')
    const other = join(f.root, 'other')
    await mkdir(join(other, '.codex'), { recursive: true })
    await writeFile(join(other, '.codex', 'config.toml'), keyring)
    await expect(verify(other)).resolves.toBeUndefined()
  } finally {
    await f.dispose()
  }
})

it('requires file-backed auth after profile and command-line credential-store precedence', async () => {
  const f = await accountAccessConfigFixture()
  const verify = (args: string[] = []) =>
    verifiedLaunchAccount(f.store, 'codex', f.env, f.cwd, args)
  try {
    await expect(verify()).resolves.toBe('codex-saved')
    await writeFile(join(f.codex, 'config.toml'), 'cli_auth_credentials_store="keyring"')
    await expect(verify()).resolves.toBeUndefined()
    await expect(verify(['-c', 'cli_auth_credentials_store=file'])).resolves.toBe('codex-saved')
    await writeFile(join(f.codex, 'config.toml'), 'cli_auth_credentials_store="file"')
    await writeFile(join(f.codex, 'work.config.toml'), 'cli_auth_credentials_store="auto"')
    await expect(verify(['--profile', 'work'])).resolves.toBeUndefined()
    await expect(
      verify(['--profile', 'work', '--config=cli_auth_credentials_store="file"'])
    ).resolves.toBe('codex-saved')
  } finally {
    await f.dispose()
  }
})

it('does not let a user setting or CLI flag bypass a managed credential-store requirement', async () => {
  const f = await accountAccessConfigFixture()
  const verify = () =>
    verifiedLaunchAccount(f.store, 'codex', f.env, f.cwd, ['-c', 'cli_auth_credentials_store=file'])
  try {
    await writeFile(join(f.codex, 'config.toml'), 'cli_auth_credentials_store="file"')
    await isolateAccessSettings(f.root, null, 'cli_auth_credentials_store="keyring"')
    await expect(verify()).resolves.toBeUndefined()
    await isolateAccessSettings(f.root, null, 'cli_auth_credentials_store="auto"')
    await expect(verify()).resolves.toBeUndefined()
    await isolateAccessSettings(f.root, null, 'cli_auth_credentials_store="file"')
    await expect(verify()).resolves.toBe('codex-saved')
    await isolateAccessSettings(f.root, null, '[')
    await expect(verify()).resolves.toBeUndefined()
    await isolateAccessSettings(f.root)
    await expect(verify()).resolves.toBe('codex-saved')
    const read = vi.mocked(readAgentAccessFile).getMockImplementation()!
    vi.mocked(readAgentAccessFile).mockImplementation((path) =>
      path === '/etc/codex/requirements.toml'
        ? Promise.reject(
            Object.assign(new Error('synthetic denied requirements'), { code: 'EACCES' })
          )
        : read(path)
    )
    await expect(verify()).resolves.toBeUndefined()
  } finally {
    await f.dispose()
  }
})

it('checks project credential stores up to the project root and honors a stronger CLI selection', async () => {
  const f = await accountAccessConfigFixture()
  const nested = join(f.cwd, 'subdir')
  const verify = (args: string[] = []) =>
    verifiedLaunchAccount(f.store, 'codex', f.env, nested, args)
  try {
    await mkdir(nested)
    // Bound discovery even when the test runner's temporary directory is itself in a checkout.
    await mkdir(join(f.root, '.git'))
    await writeFile(join(f.root, '.git', 'HEAD'), 'ref: refs/heads/main\n')
    await mkdir(join(f.root, '.codex'))
    await writeFile(join(f.root, '.codex', 'config.toml'), 'cli_auth_credentials_store="auto"')
    await mkdir(join(f.cwd, '.git'))
    await mkdir(join(f.cwd, '.codex'))
    await expect(verify()).resolves.toBeUndefined()
    await writeFile(join(f.cwd, '.git', 'HEAD'), 'ref: refs/heads/main\n')
    await expect(verify()).resolves.toBe('codex-saved')
    await writeFile(join(f.cwd, '.codex', 'config.toml'), 'cli_auth_credentials_store="keyring"')
    await expect(verify()).resolves.toBeUndefined()
    await expect(verify(['-c', 'cli_auth_credentials_store=file'])).resolves.toBe('codex-saved')
  } finally {
    await f.dispose()
  }
})

it('checks each project layer against explicit trust before accepting file credentials', async () => {
  const f = await accountAccessConfigFixture()
  const nested = join(f.cwd, 'nested')
  const verify = (args: string[] = []) =>
    verifiedLaunchAccount(f.store, 'codex', f.env, nested, args)
  try {
    await mkdir(join(nested, '.codex'), { recursive: true })
    await writeFile(join(f.cwd, '.git'), 'gitdir: synthetic')
    await mkdir(join(f.cwd, '.codex'))
    const trustKey = (dir: string) =>
      JSON.stringify(
        process.platform === 'win32' ? dir.replace(/[A-Z]/g, (letter) => letter.toLowerCase()) : dir
      )
    const root = trustKey(await realpath(f.cwd))
    const child = trustKey(await realpath(nested))
    const keyring = 'cli_auth_credentials_store="keyring"'
    const config = join(f.codex, 'config.toml')
    const disabled = `cli_auth_credentials_store="file"\n[projects.${root}]\ntrust_level="untrusted"`
    await writeFile(join(f.cwd, '.codex', 'config.toml'), keyring)
    await writeFile(config, disabled)
    await expect(verify()).resolves.toBe('codex-saved')
    await expect(
      verify(['-c', `projects={${root}={trust_level="trusted"}}`])
    ).resolves.toBeUndefined()
    await expect(verify(['exec', '--ignore-user-config'])).resolves.toBeUndefined()
    await isolateAccessSettings(f.root, null, `[projects.${root}]\ntrust_level="trusted"`)
    await expect(verify()).resolves.toBeUndefined()
    await isolateAccessSettings(f.root)
    await writeFile(join(nested, '.codex', 'config.toml'), keyring)
    await writeFile(config, `${disabled}\n[projects.${child}]\ntrust_level="untrusted"`)
    await expect(verify()).resolves.toBe('codex-saved')
    await writeFile(config, `${disabled}\n[projects.${child}]\ntrust_level="trusted"`)
    await expect(verify()).resolves.toBeUndefined()
    await writeFile(
      config,
      `[projects.${root}]\ntrust_level="trusted"\n[projects.${child}]\ntrust_level="untrusted"`
    )
    await expect(verify()).resolves.toBeUndefined()
    const trusted = `[projects.${root}]\ntrust_level="trusted"\n[projects.${child}]\ntrust_level="trusted"`
    const file = 'cli_auth_credentials_store="file"'
    await writeFile(join(nested, '.codex', 'config.toml'), file)
    // Direct trust does not establish which cwd or cloud snapshot authenticated an app-server.
    await writeFile(config, `${keyring}\n${trusted}`)
    await expect(verify()).resolves.toBeUndefined()
    await writeFile(config, `${file}\n${trusted}`)
    await expect(verify()).resolves.toBeUndefined()
    await writeFile(join(f.cwd, '.codex', 'config.toml'), file)
    await expect(verify()).resolves.toBe('codex-saved')
    await expect(verify(['-c', keyring])).resolves.toBeUndefined()
  } finally {
    await f.dispose()
  }
})

it('checks project roots used by legacy and managed discovery', async () => {
  const f = await accountAccessConfigFixture()
  const verify = () => verifiedLaunchAccount(f.store, 'codex', f.env, f.cwd)
  try {
    await mkdir(join(f.root, '.git'))
    await mkdir(join(f.root, '.codex'))
    await writeFile(join(f.root, '.codex', 'config.toml'), 'cli_auth_credentials_store="keyring"')
    await expect(verify()).resolves.toBeUndefined()
    await writeFile(join(f.root, '.git', 'HEAD'), 'ref: refs/heads/main\n')
    await writeFile(join(f.codex, 'config.toml'), 'project_root_markers=[]')
    await expect(verify()).resolves.toBe('codex-saved')
    await isolateAccessSettings(f.root, null, 'project_root_markers=[".git"]')
    await expect(verify()).resolves.toBeUndefined()
  } finally {
    await f.dispose()
  }
})

it('checks the system store when exec suppresses the user and profile layers', async () => {
  const f = await accountAccessConfigFixture()
  const verify = (...args: string[]) => verifiedLaunchAccount(f.store, 'codex', f.env, f.cwd, args)
  try {
    const user = join(f.codex, 'config.toml')
    const file = 'cli_auth_credentials_store="file"'
    const keyring = 'cli_auth_credentials_store="keyring"'
    await isolateAccessSettings(f.root, keyring)
    await writeFile(user, file)
    await writeFile(join(f.codex, 'work.config.toml'), file)
    await expect(verify('exec', '--ignore-user-config')).resolves.toBeUndefined()
    await expect(verify('e', '-p', 'work', '--ignore-user-config')).resolves.toBeUndefined()
    await expect(verify('exec', '--', '--ignore-user-config')).resolves.toBe('codex-saved')
    await isolateAccessSettings(f.root, file)
    await writeFile(user, keyring)
    await writeFile(join(f.codex, 'work.config.toml'), keyring)
    await expect(verify('exec')).resolves.toBeUndefined()
    await expect(verify('exec', '-p', 'work', '--ignore-user-config')).resolves.toBe('codex-saved')
    await expect(verify('-m', 'model', 'exec', '--ignore-user-config')).resolves.toBe('codex-saved')
    await expect(verify('exec', '--ignore-user-config', '-c', keyring)).resolves.toBeUndefined()
    await isolateAccessSettings(f.root, file, keyring)
    await expect(verify('exec', '--ignore-user-config')).resolves.toBeUndefined()
  } finally {
    await f.dispose()
  }
})

it('does not certify file credentials when an active environment or remote route replaces them', async () => {
  const f = await accountAccessConfigFixture()
  const verify = (env: NodeJS.ProcessEnv, args: string[] = []) =>
    verifiedLaunchAccount(f.store, 'codex', { ...f.env, ...env }, f.cwd, args)
  try {
    for (const env of [
      { OPENAI_API_KEY: 'synthetic-key' },
      { CODEX_ACCESS_TOKEN: 'synthetic-token' },
      { OPENAI_FEDERATION_RULE_ID: 'synthetic-rule' },
      { OPENAI_IDENTITY_TOKEN_FILE: 'synthetic-token-path' }
    ]) {
      await expect(verify(env)).resolves.toBeUndefined()
    }
    await expect(
      verify({ CODEX_API_KEY: 'synthetic-key' }, ['--model', 'model', 'exec'])
    ).resolves.toBeUndefined()
    await expect(
      verify({ CODEX_API_KEY: 'synthetic-key' }, ['-c', 'model=model', 'review'])
    ).resolves.toBeUndefined()
    await expect(verify({ CODEX_API_KEY: 'synthetic-key' }, ['app-server'])).resolves.toBe(
      'codex-saved'
    )
    await expect(verify({ CODEX_API_KEY: 'synthetic-key' }, ['--model', 'exec'])).resolves.toBe(
      'codex-saved'
    )
    await expect(verify({ OPENAI_API_KEY: '  ' })).resolves.toBe('codex-saved')
    await expect(verify({}, ['--remote', 'ws://synthetic.invalid'])).resolves.toBeUndefined()
    await expect(verify({}, ['--remote-auth-token-env=SYNTHETIC_TOKEN'])).resolves.toBeUndefined()
  } finally {
    await f.dispose()
  }
})

it.skipIf(process.platform === 'win32')(
  'applies user and CLI precedence to Unix system provider settings',
  async () => {
    const f = await accountAccessConfigFixture()
    const verify = (args: string[] = []) =>
      verifiedLaunchAccount(f.store, 'codex', f.env, f.cwd, args)
    try {
      await isolateAccessSettings(
        f.root,
        'model_provider="custom"\ncli_auth_credentials_store="auto"'
      )
      await expect(verify()).resolves.toBeUndefined()
      await writeFile(join(f.codex, 'config.toml'), 'model_provider="openai"')
      await expect(verify()).resolves.toBeUndefined()
      await expect(verify(['-c', 'cli_auth_credentials_store=file'])).resolves.toBe('codex-saved')
      await writeFile(
        join(f.codex, 'config.toml'),
        'model_provider="openai"\ncli_auth_credentials_store="file"'
      )
      await expect(verify()).resolves.toBe('codex-saved')
    } finally {
      await f.dispose()
    }
  }
)
