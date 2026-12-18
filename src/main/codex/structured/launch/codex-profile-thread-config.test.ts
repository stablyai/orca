import { chmod, mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { codexForkThreadOverrides } from '../../codex-fork-model-overrides'
import { readCodexProfileThreadConfig } from './codex-profile-thread-config'

let home: string | undefined
afterEach(async () => {
  if (home) {
    await rm(home, { recursive: true, force: true })
  }
})

it('reads a profile file as the config a chat thread runs with, and refuses one Codex cannot use', async () => {
  home = await mkdtemp(join(tmpdir(), 'codex-profile-config-'))
  await writeFile(
    join(home, 'local.config.toml'),
    'model = "m"\nmodel_provider = "p"\n[model_providers.p]\nbase_url = "http://127.0.0.1:9/v1"\n'
  )
  await expect(readCodexProfileThreadConfig(home, 'local')).resolves.toEqual({
    model: 'm',
    model_provider: 'p',
    model_providers: { p: { base_url: 'http://127.0.0.1:9/v1' } }
  })
  // A fork must leave other fields of the base provider intact, just like start and resume.
  await expect(codexForkThreadOverrides(home, { profile: 'local' }, null)).resolves.toEqual({
    config: {
      model: 'm',
      model_provider: 'p',
      'model_providers.p.base_url': 'http://127.0.0.1:9/v1'
    }
  })
  // Without the file Codex would run the thread on its default provider.
  await expect(readCodexProfileThreadConfig(home, 'missing')).rejects.toThrow(
    /Codex profile "missing" was not found: .*missing\.config\.toml is not a file/
  )
  await mkdir(join(home, 'folder.config.toml'))
  await expect(readCodexProfileThreadConfig(home, 'folder')).rejects.toThrow(/is not a file/)
  await writeFile(join(home, 'broken.config.toml'), 'model = ')
  await expect(readCodexProfileThreadConfig(home, 'broken')).rejects.toThrow(/is not valid TOML/)
  await expect(readCodexProfileThreadConfig(home, '../x')).rejects.toThrow(
    /not a valid profile name/
  )
})

// Root reads a mode-000 file, and Windows has no such mode.
it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'names the read error for a profile file that exists, without telling the user to add it',
  async () => {
    home = await mkdtemp(join(tmpdir(), 'codex-profile-config-'))
    const file = join(home, 'locked.config.toml')
    await writeFile(file, 'model = "m"\n')
    await chmod(file, 0o000)
    const read = readCodexProfileThreadConfig(home, 'locked')
    await expect(read).rejects.toThrow(/Codex profile "locked" could not be read: .*\(EACCES\)/)
    await expect(read).rejects.not.toThrow(/Add the profile file/)
  }
)

// A read of a FIFO waits for a writer, so the chat start would never settle.
it.skipIf(process.platform === 'win32')(
  'refuses a FIFO named like a profile file without reading it',
  async () => {
    home = await mkdtemp(join(tmpdir(), 'codex-profile-config-'))
    execFileSync('mkfifo', [join(home, 'pipe.config.toml')])
    await expect(readCodexProfileThreadConfig(home, 'pipe')).rejects.toThrow(/is not a file/)
  }
)

it('requires matching parsed profile settings when resuming across accounts', async () => {
  home = await mkdtemp(join(tmpdir(), 'codex-profile-resume-'))
  const previous = join(home, 'previous')
  await mkdir(previous)
  const file = join(previous, 'work.config.toml')
  await writeFile(join(home, 'work.config.toml'), 'model="m"\n[provider]\nurl="one"')
  const resume = () => readCodexProfileThreadConfig(home!, 'work', previous)
  await expect(resume()).rejects.toThrow(/not found/)
  await writeFile(file, 'provider.url="two"\nmodel="m"')
  await expect(resume()).rejects.toThrow(/does not match/)
  await writeFile(file, 'provider.url="one"\nmodel="m" # same settings')
  await expect(resume()).resolves.toEqual({ model: 'm', provider: { url: 'one' } })
})

it('requires inherited provider and tool settings to match under the named profile', async () => {
  home = await mkdtemp(join(tmpdir(), 'codex-profile-account-config-'))
  const previous = join(home, 'previous')
  await mkdir(previous)
  const profile = [
    'model_provider = "proxy"',
    '[model_providers.proxy]',
    'base_url = "https://proxy.example/v1"',
    '[mcp_servers.docs]',
    'enabled = true'
  ].join('\n')
  for (const dir of [home, previous]) {
    await writeFile(join(dir, 'work.config.toml'), profile)
  }
  const accountConfig = (provider: string, command: string, key: string) =>
    [
      `model_provider = "${provider}"`,
      '[model_providers.proxy]',
      `base_url = "https://${provider}.example/v1"`,
      `env_key = "${key}"`,
      '[mcp_servers.docs]',
      `command = "${command}"`,
      `enabled = ${provider === 'old'}`,
      '[tui]',
      `status_line = ["${provider}"]`
    ].join('\n')
  const previousConfig = join(previous, 'config.toml')
  await writeFile(join(home, 'config.toml'), accountConfig('new', 'docs', 'PROXY'))
  const resume = () => readCodexProfileThreadConfig(home!, 'work', previous)
  await writeFile(previousConfig, accountConfig('old', 'docs', 'OTHER_PROXY'))
  await expect(resume()).rejects.toThrow(/provider or tool settings/)
  await writeFile(previousConfig, accountConfig('old', 'other-docs', 'PROXY'))
  await expect(resume()).rejects.toThrow(/provider or tool settings/)
  await writeFile(previousConfig, accountConfig('old', 'docs', 'PROXY'))
  await expect(resume()).resolves.toMatchObject({ model_provider: 'proxy' })
  await writeFile(previousConfig, 'model_provider = ')
  await expect(resume()).rejects.toThrow(/could not be read: .*config\.toml/)
})
