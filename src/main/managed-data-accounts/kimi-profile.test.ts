import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { ManagedDataAccountService } from './service'

it('keeps the selected Kimi Code OAuth profile separate from the system login', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-kimi-profile-'))
  try {
    const loginHome = join(root, 'login')
    const systemHome = join(root, 'system')
    const config = '[providers."managed:kimi-code"]\nbase_url = "https://api.kimi.com/coding/v1"\n'
    for (const [home, token] of [
      [loginHome, 'test-token-managed'],
      [systemHome, 'test-token-system']
    ]) {
      await mkdir(join(home, 'credentials'), { recursive: true })
      await writeFile(join(home, 'config.toml'), config)
      await writeFile(
        join(home, 'credentials', 'kimi-code.json'),
        JSON.stringify({ access_token: token })
      )
    }
    const service = new ManagedDataAccountService(join(root, 'managed-data-accounts'))
    const state = await service.add('kimi', loginHome, 'Work')
    const savedHome = service.launchEnvironment('kimi').KIMI_CODE_HOME
    expect(savedHome).toBe(
      join(root, 'managed-data-accounts', 'kimi', state.activeAccountId!, 'data')
    )
    expect(await readFile(join(savedHome, 'credentials', 'kimi-code.json'), 'utf8')).toBe(
      '{"access_token":"test-token-managed"}'
    )
    await service.select('kimi', null)
    expect(service.launchEnvironment('kimi')).toEqual({})
    expect(await readFile(join(systemHome, 'credentials', 'kimi-code.json'), 'utf8')).toBe(
      '{"access_token":"test-token-system"}'
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
