import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { createCodexModelCatalogProbe } from './codex-model-catalog-probe'

it('lists configured provider models when Codex reports an empty native inventory', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-codex-provider-catalog-'))
  onTestFinished(() => rm(directory, { recursive: true, force: true }))
  const profile = join(directory, 'local.config.toml')
  await writeFile(
    profile,
    'model = "local-model"\nmodel_provider = "local"\nmodel_reasoning_effort = "xhigh"'
  )
  await writeFile(
    join(directory, 'other.config.toml'),
    'model = "other"\nmodel_provider = "absent"'
  )
  await writeFile(join(directory, 'broken.config.toml'), 'model = [')
  const probe = createCodexModelCatalogProbe({
    resolveEnvironment: async () => ({}),
    resolveCommand: () => ({ command: process.execPath, prefixArgs: [] }),
    runSession: async (_invocation, body) =>
      body({
        request: async (method) => {
          switch (method) {
            case 'account/read':
              return { account: null, requiresOpenaiAuth: false }
            case 'model/list':
              return { data: [], nextCursor: null }
            case 'config/read':
              return {
                config: {
                  model_providers: {
                    local: { name: 'Local', base_url: 'http://localhost/v1?key=SECRET_SENTINEL' }
                  }
                }
              }
            default:
              throw new Error(`Unexpected Codex request ${method}`)
          }
        },
        notify: () => {}
      })
  })
  const listing = await probe({ variable: 'CODEX_HOME', path: directory }, { cwd: directory })
  expect(listing.models).toMatchObject([
    {
      id: 'codex-provider:local/local-model',
      label: 'local-model · Local',
      efforts: [{ value: 'xhigh', label: 'Extra high' }]
    }
  ])
  expect(JSON.stringify(listing)).not.toContain('SECRET_SENTINEL')
  await rm(profile)
  await expect(
    probe({ variable: 'CODEX_HOME', path: directory }, { cwd: directory })
  ).rejects.toThrow('codex app-server listed no models')
})

it('calls an account signed out unless the provider has a key Codex can send', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-codex-provider-key-'))
  onTestFinished(() => rm(directory, { recursive: true, force: true }))
  const list = async (
    provider: Record<string, unknown>,
    selected: string | null,
    env: NodeJS.ProcessEnv
  ) => {
    const probe = createCodexModelCatalogProbe({
      resolveEnvironment: async () => env,
      resolveCommand: () => ({ command: process.execPath, prefixArgs: [] }),
      runSession: async (_invocation, body) =>
        body({
          request: async (method) =>
            method === 'account/read'
              ? { account: null, requiresOpenaiAuth: true }
              : method === 'model/list'
                ? { data: [{ model: 'built-in', supportedReasoningEfforts: [] }], nextCursor: null }
                : {
                    config: {
                      model: selected && 'own',
                      model_provider: selected,
                      model_providers: {
                        local: { name: 'Local', ...provider },
                        other: { name: 'Other', requires_openai_auth: true }
                      }
                    }
                  },
          notify: () => {}
        })
    })
    const { models, unavailable } = await probe(
      { variable: 'CODEX_HOME', path: directory },
      { cwd: directory }
    )
    return [unavailable?.reason ?? 'ready', models.map(({ id }) => id)]
  }
  const keyed = { requires_openai_auth: true, env_key: 'LOCAL_KEY' }
  const ready = ['ready', ['built-in', 'own']]
  const signedOut = ['notSignedIn', ['built-in', 'own']]

  expect(await list(keyed, 'local', { LOCAL_KEY: 'key' })).toEqual(ready)
  expect(await list(keyed, 'local', { LOCAL_KEY: ' ' })).toEqual(signedOut)
  expect(await list(keyed, 'local', {})).toEqual(signedOut)
  expect(await list({ requires_openai_auth: true }, 'local', {})).toEqual(signedOut)

  const inherited = { requires_openai_auth: true, env_key: 'constructor' }
  expect(await list(inherited, 'local', {})).toEqual(signedOut)

  await writeFile(join(directory, 'o.config.toml'), 'model = "own"\nmodel_provider = "other"')
  expect(await list(keyed, 'local', { LOCAL_KEY: 'key' })).toEqual(ready)
  await rm(join(directory, 'o.config.toml'))

  await writeFile(join(directory, 'p.config.toml'), 'model = "own"\nmodel_provider = "local"')
  const profile = 'codex-provider:local/own'
  expect(await list(keyed, null, { LOCAL_KEY: 'key' })).toEqual(['ready', [profile]])
  expect(await list(keyed, null, {})).toEqual(['notSignedIn', ['built-in', profile]])
  expect(await list({ requires_openai_auth: true }, null, {})).toEqual([
    'notSignedIn',
    ['built-in', profile]
  ])

  await writeFile(join(directory, '.env'), 'LOCAL_KEY=')
  expect(await list(keyed, 'local', { LOCAL_KEY: 'key' })).toEqual(signedOut)

  await rm(join(directory, 'p.config.toml'))
  const reserved = { requires_openai_auth: true, env_key: 'CODEX_LOCAL_KEY' }
  await writeFile(join(directory, '.env'), 'CODEX_LOCAL_KEY=key')
  expect(await list(reserved, 'local', {})).toEqual(signedOut)
  await writeFile(join(directory, '.env'), 'CODEX_LOCAL_KEY=')
  expect(await list(reserved, 'local', { CODEX_LOCAL_KEY: 'key' })).toEqual(ready)
})
