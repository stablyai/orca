import { writeFile } from 'node:fs/promises'
import type * as FsPromises from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { accountAccessConfigFixture } from './account-access-config.test-fixture'
import { assertProjectAgentAccess, verifiedLaunchAccount } from './project-agent-access'
import { nativeLaunchAccountConfiguration } from './native-launch-account-config'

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

vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof FsPromises>()
  return { ...fs, readFile: vi.fn(fs.readFile) }
})

it('checks Claude inline, file and SDK settings without trusting the saved login alone', async () => {
  const f = await accountAccessConfigFixture()
  try {
    const input = { store: f.store, cwd: f.cwd, env: f.env, agent: 'claude' }
    await expect(assertProjectAgentAccess(input)).resolves.toBeUndefined()
    const credential = JSON.stringify({ env: { ANTHROPIC_API_KEY: 'synthetic' } })
    await writeFile(join(f.cwd, 'credential.json'), credential)
    await writeFile(join(f.cwd, 'clean.json'), '{"effortLevel":"high"}')
    for (const args of [
      ['--settings', credential],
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

it('allows unused Codex providers until the launch selects them', async () => {
  const f = await accountAccessConfigFixture()
  try {
    const input = { store: f.store, cwd: f.cwd, env: f.env, agent: 'codex' }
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
  } finally {
    await f.dispose()
  }
})
