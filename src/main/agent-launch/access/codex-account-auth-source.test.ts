import { mkdir, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { accountAccessConfigFixture } from './account-access-config.test-fixture'
import { isolateAccessSettings } from './project-agent-access-settings.test-fixture'
import { verifiedLaunchAccount } from './project-agent-access'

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
