import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { syncSystemConfigIntoManagedCodexHome } from './codex-config-mirror'
import { stripOAuthHomeModelProviderPin } from './codex-config-oauth-provider-guard'

const SYSTEM_CONFIG = `model_provider = "custom"
model = "gpt-5.1"

[model_providers.custom]
name = "custom"
wire_api = "responses"
requires_openai_auth = true
base_url = "http://127.0.0.1:8317/v1"
`

const OAUTH_AUTH = JSON.stringify({
  OPENAI_API_KEY: null,
  tokens: {
    access_token: 'access',
    id_token: 'id',
    refresh_token: 'refresh'
  }
})

describe('Codex managed config mirror provider guard', () => {
  const dirs: string[] = []

  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  function homes(auth: string | null = OAUTH_AUTH): {
    runtimeHomePath: string
    systemHomePath: string
  } {
    const dir = mkdtempSync(join(tmpdir(), 'orca-codex-provider-mirror-'))
    dirs.push(dir)
    const runtimeHomePath = join(dir, 'managed-home')
    const systemHomePath = join(dir, 'system')
    mkdirSync(runtimeHomePath, { recursive: true })
    mkdirSync(systemHomePath, { recursive: true })
    writeFileSync(join(systemHomePath, 'config.toml'), SYSTEM_CONFIG)
    if (auth !== null) {
      writeFileSync(join(runtimeHomePath, 'auth.json'), auth)
    }
    return { runtimeHomePath, systemHomePath }
  }

  function runtimeConfig(runtimeHomePath: string): string {
    return readFileSync(join(runtimeHomePath, 'config.toml'), 'utf8')
  }

  it('strips the root provider pin when seeding an OAuth-only managed home', () => {
    const { runtimeHomePath, systemHomePath } = homes()

    expect(syncSystemConfigIntoManagedCodexHome({ runtimeHomePath, systemHomePath })).toBe(true)

    const config = runtimeConfig(runtimeHomePath)
    expect(config).not.toMatch(/^model_provider\s*=/m)
    expect(config).toContain('model = "gpt-5.1"')
    expect(config).toContain('[model_providers.custom]')
    expect(config).toContain('requires_openai_auth = true')
  })

  it('self-heals a managed home already seeded with the provider pin', () => {
    const { runtimeHomePath, systemHomePath } = homes()
    writeFileSync(
      join(runtimeHomePath, 'config.toml'),
      `model_provider = "custom"\nmodel = "gpt-5.1"\n`
    )

    expect(syncSystemConfigIntoManagedCodexHome({ runtimeHomePath, systemHomePath })).toBe(true)

    const config = runtimeConfig(runtimeHomePath)
    expect(config).not.toMatch(/^model_provider\s*=/m)
    expect(config).toContain('[model_providers.custom]')
  })

  it('keeps the provider pin for an API-key home', () => {
    const { runtimeHomePath, systemHomePath } = homes(
      JSON.stringify({ OPENAI_API_KEY: 'sk-test', auth_mode: 'apikey' })
    )

    expect(syncSystemConfigIntoManagedCodexHome({ runtimeHomePath, systemHomePath })).toBe(true)

    expect(runtimeConfig(runtimeHomePath)).toMatch(/^model_provider = "custom"$/m)
  })

  it('keeps the provider pin when the destination home has no auth', () => {
    const { runtimeHomePath, systemHomePath } = homes(null)

    expect(syncSystemConfigIntoManagedCodexHome({ runtimeHomePath, systemHomePath })).toBe(true)

    expect(runtimeConfig(runtimeHomePath)).toMatch(/^model_provider = "custom"$/m)
  })

  it('keeps an explicit openai provider pin', () => {
    expect(stripOAuthHomeModelProviderPin('model_provider = "openai"\nmodel = "gpt-5"\n')).toBe(
      'model_provider = "openai"\nmodel = "gpt-5"\n'
    )
  })

  it('removes an empty model_provider assignment in an OAuth-only home', () => {
    expect(stripOAuthHomeModelProviderPin('model_provider = ""\nmodel = "gpt-5"\n')).toBe(
      'model = "gpt-5"\n'
    )
  })

  it('removes only the root pin and preserves comments, CRLF and provider tables', () => {
    const config = [
      '# keep this comment',
      'model = "gpt-5"',
      'model_provider = "custom" # inline',
      '',
      '[model_providers.custom]',
      'model_provider = "not-root"',
      ''
    ].join('\r\n')

    expect(stripOAuthHomeModelProviderPin(config)).toBe(
      [
        '# keep this comment',
        'model = "gpt-5"',
        '',
        '[model_providers.custom]',
        'model_provider = "not-root"',
        ''
      ].join('\r\n')
    )
  })
})
