import { mkdir, unlink, writeFile } from 'node:fs/promises'
import { runProcess } from '@orca/process-host'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { accountAccessConfigFixture } from './account-access-config.test-fixture'
import { assertProjectAgentAccess, verifiedLaunchAccount } from './project-agent-access'
import { nativeLaunchAccountConfiguration } from './native-launch-account-config'
import { BYTE_ORDER_MARK } from '../../../shared/text/byte-order-mark'

function sparseArgs(): string[] {
  const args: string[] = []
  args.length = 1
  return args
}

function verifyNative(
  f: Awaited<ReturnType<typeof accountAccessConfigFixture>>,
  provider: string,
  launch: unknown
) {
  const configuration = nativeLaunchAccountConfiguration(provider, launch)
  return verifiedLaunchAccount(
    f.store,
    provider,
    f.env,
    f.cwd,
    configuration.args,
    configuration.settings
  )
}

vi.mock('./agent-access-settings-reader', () => ({ readAgentAccessFile: vi.fn() }))

it('checks managed Claude overrides even when the base file is empty and user settings are disabled', async () => {
  const f = await accountAccessConfigFixture()
  try {
    const verify = () =>
      verifiedLaunchAccount(f.store, 'claude', f.env, f.cwd, ['--setting-sources', ''])
    const dir = join(f.root, 'managed-settings.d')
    await mkdir(dir)
    const helper = '{"customHeadersHelper":"never-run-this"}'
    await writeFile(
      join(f.claude, '.claude.json'),
      `${BYTE_ORDER_MARK}{"oauthAccount":{"emailAddress":"engineer@example.org"}}`
    )
    await writeFile(join(f.root, 'managed-settings.json'), '')
    await writeFile(join(dir, '.ignored.json'), helper)
    await writeFile(join(dir, 'ignored.json.bak'), helper)
    await expect(verify()).resolves.toBe('claude-saved')
    const override = join(dir, '10-policy.json')
    for (const contents of [
      helper,
      BYTE_ORDER_MARK + helper,
      '{"env":{"ANTHROPIC_API_KEY":"synthetic"}}',
      '{"policyHelper":"never-run-this"}',
      '{broken'
    ]) {
      await writeFile(override, contents)
      await expect(verify()).resolves.toBeUndefined()
    }
  } finally {
    await f.dispose()
  }
})

it('checks Claude inline, file and SDK settings without trusting the saved login alone', async () => {
  const f = await accountAccessConfigFixture()
  try {
    const input = { store: f.store, cwd: f.cwd, env: f.env, agent: 'claude' }
    await expect(assertProjectAgentAccess(input)).resolves.toBeUndefined()
    const gateway = { ANTHROPIC_BASE_URL: 'https://proxy.example.org' }
    await expect(
      assertProjectAgentAccess({ ...input, env: { ...f.env, ...gateway } })
    ).rejects.toThrow('could not be verified')
    await expect(
      assertProjectAgentAccess({
        ...input,
        env: { ...f.env, ANTHROPIC_BASE_URL: 'https://api.anthropic.com/' }
      })
    ).resolves.toBeUndefined()
    const credential = JSON.stringify({ env: { ANTHROPIC_API_KEY: 'synthetic' } })
    await writeFile(join(f.cwd, 'credential.json'), credential)
    await writeFile(join(f.cwd, 'clean.json'), '{"effortLevel":"high"}')
    for (const args of [
      ['--settings', credential],
      ['--settings', JSON.stringify({ env: gateway })],
      ['--settings', JSON.stringify({ env: { CLAUDE_SECURESTORAGE_CONFIG_DIR: '' } })],
      ['--settings', JSON.stringify({ env: { CLAUDE_CONFIG_DIR: 'another-home' } })],
      [`--settings=${credential}`],
      ['--settings', 'credential.json'],
      ['--settings', join(f.cwd, 'credential.json')],
      ['--settings', '{"apiKeyHelper":"never-execute-this"}'],
      ['--settings', 'absent.json'],
      ['--settings', '{broken'],
      ['--settings']
    ]) {
      await expect(assertProjectAgentAccess({ ...input, args })).rejects.toMatchObject({
        code: 'project_agent_access_denied'
      })
    }
    await expect(
      assertProjectAgentAccess({ ...input, command: `claude --settings '${credential}'` })
    ).rejects.toThrow('could not be verified')
    await expect(
      assertProjectAgentAccess({ ...input, args: ['--settings', 'clean.json'] })
    ).resolves.toBeUndefined()
    await expect(
      assertProjectAgentAccess({ ...input, args: ['--', '--settings', credential] })
    ).resolves.toBeUndefined()
    for (const launch of [
      { options: { settingSources: sparseArgs() } },
      { prefixArgs: sparseArgs() },
      { prefixArgs: ['--settings', credential] },
      { options: { extraArgs: { settings: credential } } },
      { options: { settings: { apiKeyHelper: 'never-execute-this' } } }
    ]) {
      await expect(verifyNative(f, 'claude', launch)).resolves.toBeUndefined()
    }
    await expect(
      verifyNative(f, 'claude', {
        options: { settings: { fastMode: false }, extraArgs: { settings: 'clean.json' } }
      })
    ).resolves.toBe('claude-saved')
  } finally {
    await f.dispose()
  }
})

it('uses the effective Claude setting sources while always checking explicit settings', async () => {
  const f = await accountAccessConfigFixture()
  try {
    const input = { store: f.store, cwd: f.cwd, env: f.env, agent: 'claude' }
    const helper = '{"apiKeyHelper":"never-run-this"}'
    await mkdir(join(f.cwd, '.claude'))
    await writeFile(join(f.claude, 'settings.json'), '')
    await writeFile(join(f.cwd, '.claude', 'settings.json'), '')
    await writeFile(join(f.cwd, '.claude', 'settings.local.json'), '')
    await expect(assertProjectAgentAccess(input)).resolves.toBeUndefined()
    await writeFile(join(f.cwd, '.claude', 'settings.json'), helper)
    await expect(assertProjectAgentAccess(input)).rejects.toThrow('could not be verified')
    await expect(
      assertProjectAgentAccess({ ...input, command: 'claude --setting-sources user' })
    ).resolves.toBeUndefined()
    await expect(
      verifyNative(f, 'claude', { options: { settingSources: ['user', 'local'] } })
    ).resolves.toBe('claude-saved')
    for (const args of [
      ['--setting-sources=user,project'],
      ['--setting-sources', 'user', '--settings', helper],
      ['--system-prompt', '--setting-sources=user'],
      ['--', '--setting-sources=user']
    ]) {
      await expect(assertProjectAgentAccess({ ...input, args })).rejects.toThrow(
        'could not be verified'
      )
    }
    await writeFile(join(f.cwd, '.claude', 'settings.local.json'), helper)
    await expect(
      verifyNative(f, 'claude', { options: { settingSources: ['local'] } })
    ).resolves.toBeUndefined()
    await expect(verifyNative(f, 'claude', { options: { settingSources: [] } })).resolves.toBe(
      'claude-saved'
    )
  } finally {
    await f.dispose()
  }
})

it.skipIf(process.platform === 'win32')(
  'refuses config and identity pipes without waiting for a writer',
  async () => {
    const f = await accountAccessConfigFixture()
    try {
      const input = { store: f.store, cwd: f.cwd, env: f.env }
      const claude = { ...input, agent: 'claude' }
      const codex = { ...input, agent: 'codex' }
      const pipe = async (path: string) => {
        const result = await runProcess({ program: 'mkfifo', args: [path], timeoutMs: 2000 })
        expect(result.code).toBe(0)
      }
      await expect(assertProjectAgentAccess(claude)).resolves.toBeUndefined()
      await expect(assertProjectAgentAccess(codex)).resolves.toBeUndefined()
      await pipe(join(f.cwd, 'explicit.json'))
      await expect(
        assertProjectAgentAccess({ ...claude, args: ['--settings', 'explicit.json'] })
      ).rejects.toThrow('could not be verified')
      await mkdir(join(f.cwd, '.claude'))
      await pipe(join(f.cwd, '.claude', 'settings.json'))
      await expect(assertProjectAgentAccess(claude)).rejects.toThrow('could not be verified')
      await mkdir(join(f.cwd, '.codex'))
      const config = join(f.cwd, '.codex', 'config.toml')
      await pipe(config)
      await expect(assertProjectAgentAccess(codex)).rejects.toThrow('could not be verified')
      await unlink(config)
      await expect(assertProjectAgentAccess(codex)).resolves.toBeUndefined()
      const auth = join(f.codex, 'auth.json')
      await unlink(auth)
      await pipe(auth)
      await expect(assertProjectAgentAccess(codex)).rejects.toThrow('could not be verified')
    } finally {
      await f.dispose()
    }
  }
)

it('verifies the account when limits are added during project resolution', async () => {
  const f = await accountAccessConfigFixture()
  try {
    const launch = (account: string) => {
      f.settings.agentAccessPolicy.projects.project = { agents: { codex: {} } }
      const store = {
        ...f.store,
        getProjects: () => {
          f.settings.agentAccessPolicy.projects.project = {
            agents: { codex: { accountIds: [account] } }
          }
          return [f.project]
        }
      }
      return assertProjectAgentAccess({ store, cwd: f.cwd, agent: 'codex', env: f.env })
    }
    await expect(launch('codex-saved')).resolves.toBeUndefined()
    await expect(launch('another-account')).rejects.toThrow('not allowed in this project')
  } finally {
    await f.dispose()
  }
})

it('allows unused Codex providers until the launch selects them', async () => {
  const f = await accountAccessConfigFixture()
  try {
    const input = { store: f.store, cwd: f.cwd, env: f.env, agent: 'codex' }
    await expect(
      assertProjectAgentAccess({ ...input, command: 'bash -c "CODEX_HOME=/other codex"' })
    ).rejects.toThrow('could not be verified')
    const unused = '[model_providers.other]\nenv_key="OTHER_KEY"'
    for (const config of [unused, `model_provider="openai"\n${unused}`]) {
      await writeFile(join(f.codex, 'config.toml'), config)
      await expect(assertProjectAgentAccess(input)).resolves.toBeUndefined()
      await expect(
        assertProjectAgentAccess({ ...input, args: ['-c', 'model_provider=other'] })
      ).rejects.toThrow('could not be verified')
    }
  } finally {
    await f.dispose()
  }
})

it('refuses Codex providers and credential overrides from TOML, profiles and CLI arguments', async () => {
  const f = await accountAccessConfigFixture()
  try {
    const input = { store: f.store, cwd: f.cwd, env: f.env, agent: 'codex' }
    for (const args of [
      ['-c', 'model_provider=custom'],
      ['--config=model_provider="custom"'],
      ['-cmodel_provider=custom'],
      ['-c=model_provider=custom'],
      ['-c', '"model_provider"="custom"'],
      ['-c', 'model_providers.openai.env_key="OTHER_KEY"'],
      ['-c', 'model_providers={openai={env_key="OTHER_KEY"}}'],
      ['--oss'],
      ['-c']
    ]) {
      await expect(assertProjectAgentAccess({ ...input, args })).rejects.toThrow(
        'could not be verified'
      )
    }
    await expect(
      assertProjectAgentAccess({ ...input, command: 'codex -c model_provider=custom' })
    ).rejects.toThrow('could not be verified')
    for (const config of [
      'model_provider="custom"',
      '[model_providers.openai]\nenv_key="OTHER_KEY"',
      '[model_providers.openai]\nexperimental_bearer_token="synthetic"',
      '[broken'
    ]) {
      await writeFile(join(f.codex, 'config.toml'), config)
      await expect(assertProjectAgentAccess(input)).rejects.toThrow('could not be verified')
    }
    await writeFile(join(f.codex, 'config.toml'), 'model_provider="openai"')
    await writeFile(join(f.codex, 'alternate.config.toml'), 'model_provider="custom"')
    for (const args of [['--profile', 'alternate'], ['-palternate'], ['-c', 'profile=alternate']]) {
      await expect(assertProjectAgentAccess({ ...input, args })).rejects.toThrow(
        'could not be verified'
      )
    }
    await writeFile(join(f.codex, 'alternate.config.toml'), 'model_provider="openai"')
    await expect(
      assertProjectAgentAccess({
        ...input,
        args: ['--profile', 'alternate', '-c', 'model_reasoning_effort=high']
      })
    ).resolves.toBeUndefined()
    await expect(
      assertProjectAgentAccess({ ...input, args: ['-c', 'model_provider=openai'] })
    ).resolves.toBeUndefined()
    await expect(
      verifyNative(f, 'codex', {
        args: ['-c', 'model_provider=custom']
      })
    ).resolves.toBeUndefined()
    await expect(verifyNative(f, 'codex', { args: sparseArgs() })).resolves.toBeUndefined()
  } finally {
    await f.dispose()
  }
})
