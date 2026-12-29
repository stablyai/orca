import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { codexProviderChanged, readCodexProviderSnapshot } from './codex-provider-refresh'

it('never moves a saved chat to a different provider or reconnects during a missing credential write', async () => {
  const home = await mkdtemp(join(tmpdir(), 'codex-provider-'))
  const config = join(home, 'config.toml')
  const auth = join(home, 'auth.json')
  const direct = `model_provider = "custom"
[model_providers.custom]
base_url = "https://one.invalid/v1"
requires_openai_auth = true`
  try {
    await writeFile(config, direct)
    await writeFile(auth, '{"OPENAI_API_KEY":"fake-first"}')
    const snapshot = await readCodexProviderSnapshot(home, 'custom')
    if (!snapshot) {
      throw new Error('No launch provider')
    }
    await writeFile(config, `${direct}\n[projects.repo]\ntrust_level = "trusted"`)
    expect(await codexProviderChanged(home, snapshot)).toBe(false)
    await writeFile(config, direct.replaceAll('custom', 'other'))
    await writeFile(auth, '{"OPENAI_API_KEY":"fake-other"}')
    expect(await codexProviderChanged(home, snapshot)).toBe(false)
    await writeFile(config, direct)
    expect(await codexProviderChanged(home, snapshot)).toBe(true)
    await rm(auth)
    await writeFile(config, direct.replace('one.invalid', 'two.invalid'))
    expect(await codexProviderChanged(home, snapshot)).toBe(false)
    await writeFile(auth, '{"OPENAI_API_KEY":"fake-first"}')
    expect(await codexProviderChanged(home, snapshot)).toBe(true)
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})
