import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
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
