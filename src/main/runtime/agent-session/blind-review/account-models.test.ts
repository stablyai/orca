import { mkdtemp, writeFile, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, onTestFinished, test, vi } from 'vitest'
import { kimiConnection, piConnection } from './account-models'
import { openCodeConnection } from './opencode-models'
import { accountProfileConnection, terminalProfileConnection } from './profile-models'
import { scopedModelConnection } from './model-connection'

async function account() {
  const home = await mkdtemp(join(tmpdir(), 'orca-review-account-'))
  onTestFinished(() => rm(home, { recursive: true, force: true }))
  return home
}

test('account profiles reject implicit substitutions, ambiguous models and mismatched sign-ins', async () => {
  const home = await account()
  await writeFile(join(home, '.env'), 'GEMINI_API_KEY=selected\nORCA_CONTEXT=private')
  const file = join(home, 'settings.json')
  await writeFile(file, '{"security":{"auth":{"selectedType":"oauth-personal"}}}')
  await expect(accountProfileConnection('gemini', home, 'fixture')).rejects.toThrow()
  await writeFile(file, '{"security":{"auth":{"selectedType":"gemini-api-key"}}}')
  expect(await accountProfileConnection('gemini', home, 'fixture')).toEqual({
    protocol: 'gemini',
    base: 'https://generativelanguage.googleapis.com/v1beta',
    model: 'fixture',
    key: 'selected'
  })
  const entry = '  - {provider: openai, model: fixture, apiKey: selected}\n'
  const read = () => terminalProfileConnection('continue', { CONTINUE_GLOBAL_DIR: home }, 'fixture')
  await writeFile(join(home, 'config.yaml'), `models:\n${entry}${entry}`)
  await expect(read()).rejects.toThrow()
  await writeFile(join(home, 'config.yaml'), `models:\n${entry}`)
  expect(await read()).toEqual({
    protocol: 'chat',
    base: 'https://api.openai.com/v1',
    key: 'selected',
    model: 'fixture'
  })
  await writeFile(join(home, '.env'), 'DEEPSEEK_API_KEY=$PRIVATE')
  await expect(accountProfileConnection('dsh', home, 'fixture')).rejects.toThrow()
})

test('provider-specific endpoints cannot silently use a different protocol or credential', () => {
  const env = {
    COPILOT_PROVIDER_API_KEY: 'selected',
    COPILOT_PROVIDER_BASE_URL: 'https://models.invalid',
    COPILOT_PROVIDER_TYPE: 'anthropic',
    COPILOT_MODEL: 'fixture'
  }
  expect(scopedModelConnection('copilot', env, 'fixture')).toEqual({
    protocol: 'messages',
    base: 'https://models.invalid/v1',
    key: 'selected',
    model: 'fixture'
  })
  expect(() =>
    scopedModelConnection('copilot', { ...env, OPENAI_API_KEY: 'other' }, 'fixture')
  ).toThrow()
  expect(() =>
    scopedModelConnection('copilot', { ...env, COPILOT_PROVIDER_BASE_URL: '' }, 'fixture')
  ).toThrow()
  expect(() =>
    scopedModelConnection('aider', { OPENAI_API_KEY: 'one', AIDER_MODEL: 'other' }, 'fixture')
  ).toThrow()
  expect(() =>
    scopedModelConnection(
      'copilot',
      { ...env, OPENAI_API_BASE: 'https://other.invalid' },
      'fixture'
    )
  ).toThrow()
  expect(() =>
    scopedModelConnection(
      'aider',
      {
        AIDER_OPENAI_API_BASE: 'https://a.invalid',
        OPENAI_BASE_URL: 'https://b.invalid',
        OPENAI_API_KEY: 'selected'
      },
      'fixture'
    )
  ).toThrow()
  expect(scopedModelConnection('dsh', { DEEPSEEK_API_KEY: 'selected' }, 'fixture')).toEqual({
    protocol: 'messages',
    base: 'https://api.deepseek.com/anthropic/v1',
    key: 'selected',
    model: 'fixture'
  })
})

test('OpenCode cannot apply account credentials to a config URL or reuse a stale V1 login for V2', async () => {
  const home = await account()
  const env = { HOME: home, XDG_DATA_HOME: home, XDG_CONFIG_HOME: home }
  await mkdir(join(home, 'opencode'))
  const auth = {
    openai: { type: 'api', key: 'selected' },
    other: { type: 'oauth', refresh: 'unrelated' }
  }
  await writeFile(join(home, 'opencode', 'auth.json'), JSON.stringify(auth))
  expect(await openCodeConnection('opencode', env, 'openai/model')).toEqual({
    protocol: 'chat',
    base: 'https://api.openai.com/v1',
    key: 'selected',
    model: 'model'
  })
  await expect(openCodeConnection('opencode2', env, 'openai/model')).rejects.toThrow()
  const provider = {
    npm: '@ai-sdk/openai-compatible',
    options: { baseURL: 'https://other.invalid/v1' }
  }
  const configured = (apiKey?: string) => ({
    ...env,
    OPENCODE_CONFIG_CONTENT: JSON.stringify({
      provider: { openai: { ...provider, options: { ...provider.options, apiKey } } },
      plugin: ['private'],
      instructions: ['private']
    })
  })
  for (const key of [undefined, '{env:PRIVATE}', '{file:../history}']) {
    await expect(openCodeConnection('opencode', configured(key), 'openai/model')).rejects.toThrow()
  }
  expect(await openCodeConnection('opencode', configured('custom'), 'openai/model')).toEqual({
    protocol: 'chat',
    base: 'https://other.invalid/v1',
    key: 'custom',
    model: 'model'
  })
})

test('pinned Kilo and MiMo accounts ignore inline logins even when their saved key is absent', async () => {
  const home = await account()
  const login = (key: string) => JSON.stringify({ openai: { type: 'api', key } })
  for (const [agent, dir] of [
    ['kilo', 'kilo'],
    ['mimo-code', 'mimocode']
  ] as const) {
    const env = {
      HOME: home,
      XDG_DATA_HOME: home,
      XDG_CONFIG_HOME: home,
      KILO_AUTH_CONTENT: login('other'),
      MIMOCODE_AUTH_CONTENT: login('other')
    }
    await mkdir(join(home, dir))
    const read = () => openCodeConnection(agent, env, 'openai/model')
    await expect(read()).rejects.toThrow()
    await writeFile(join(home, dir, 'auth.json'), login('pinned'))
    await expect(read()).resolves.toMatchObject({ key: 'pinned' })
  }
})

test('Kimi selects the configured alias and never redirects a managed token or copies refresh state', async () => {
  const nowSeconds = 1_800_000_000
  vi.useFakeTimers({ toFake: ['Date'], now: nowSeconds * 1000 })
  onTestFinished(() => {
    vi.useRealTimers()
  })
  const home = await account()
  const config = join(home, 'config.toml')
  const provider =
    '[models.demo]\nprovider="managed:kimi-code"\nmodel="actual"\n[providers."managed:kimi-code"]\ntype="kimi"\n'
  await writeFile(config, provider)
  await mkdir(join(home, 'credentials'))
  const token = join(home, 'credentials', 'kimi-code.json')
  const login = {
    access_token: 'grant',
    refresh_token: 'private',
    expires_at: nowSeconds + 121
  }
  await writeFile(token, JSON.stringify(login))
  const read = () => kimiConnection(home, 'demo', {})
  expect(await read()).toEqual({
    protocol: 'chat',
    base: 'https://api.kimi.com/coding/v1',
    key: 'grant',
    model: 'actual'
  })
  await expect(
    kimiConnection(home, 'demo', { KIMI_CODE_BASE_URL: 'https://other.invalid' })
  ).rejects.toThrow()
  await writeFile(config, `${provider}base_url="https://other.invalid"`)
  await expect(read()).rejects.toThrow()
  await writeFile(config, provider)
  // A grant expiring at the review deadline is too short.
  await writeFile(token, JSON.stringify({ ...login, expires_at: nowSeconds + 120 }))
  await expect(read()).rejects.toThrow()
})

test('Pi cannot run a key command or apply provider overrides to the saved key', async () => {
  const home = await account()
  const save = (key: string) =>
    writeFile(join(home, 'auth.json'), JSON.stringify({ openai: { type: 'api_key', key } }))
  await save('!echo private')
  await expect(piConnection(home, 'openai/model')).rejects.toThrow()
  await save('selected')
  expect(await piConnection(home, 'openai/model')).toEqual({
    protocol: 'chat',
    base: 'https://api.openai.com/v1',
    key: 'selected',
    model: 'model'
  })
  await writeFile(
    join(home, 'models.json'),
    '{"providers":{"openai":{"baseUrl":"https://other.invalid"}}}'
  )
  await expect(piConnection(home, 'openai/model')).rejects.toThrow()
})
