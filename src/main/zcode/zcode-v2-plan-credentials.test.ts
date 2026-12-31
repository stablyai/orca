import { createCipheriv, createHash, randomBytes } from 'node:crypto'
import {
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readZcodeV2PlanCredential, type ZcodeCredentialHost } from './zcode-v2-plan-credentials'
import { readZcodeUsageCredentials } from '../rate-limits/providers/zcode/zcode-usage-credentials'
import { fetchZcodeRateLimits } from '../rate-limits/providers/zcode/zcode-usage-fetcher'

let dir: string
let host: ZcodeCredentialHost
const fixtureRoot = join(import.meta.dirname, 'fixtures', 'v2-upstream')
function install(name = 'zai') {
  cpSync(join(fixtureRoot, name), join(dir, '.zcode', 'v2'), { recursive: true })
}
function legacy() {
  mkdirSync(join(dir, '.zcode', 'cli'), { recursive: true })
  writeFileSync(
    join(dir, '.zcode', 'cli', 'config.json'),
    JSON.stringify({
      model: 'legacy/GLM',
      provider: {
        legacy: { options: { apiKey: 'synthetic-legacy-key', baseURL: 'https://open.bigmodel.cn' } }
      }
    })
  )
}
function quota() {
  return new Response(
    JSON.stringify({
      success: true,
      data: { limits: [{ type: 'TOKENS_LIMIT', unit: 3, number: 5, percentage: 12 }] }
    })
  )
}
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orca-zcode-v2-'))
  host = {
    home: dir,
    platform: 'linux',
    username: 'synthetic-user',
    env: { ZCODE_DATA_BASE_DIR: dir, ZCODE_CREDENTIAL_SECRET: 'synthetic-secret' }
  }
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => quota())
  )
})
afterEach(() => {
  vi.unstubAllGlobals()
  rmSync(dir, { recursive: true, force: true })
})

describe('upstream-written ZCode v2 stores', () => {
  it.each(['zai', 'bigmodel'])(
    'reads selected %s plan, exact encoded identity key and site without writing',
    async (name) => {
      install(name)
      const before = readFileSync(join(dir, '.zcode', 'v2', 'credentials.json'))
      expect(readZcodeV2PlanCredential(host)).toMatchObject({
        status: 'ok',
        apiKey: `synthetic-${name}-key`,
        baseUrl: name === 'zai' ? 'https://api.z.ai' : 'https://open.bigmodel.cn'
      })
      const result = await fetchZcodeRateLimits({ credentialHost: host })
      expect(result.status).toBe('ok')
      const call = vi.mocked(fetch).mock.calls[0]
      expect(String(call[0])).toContain(name === 'zai' ? 'api.z.ai' : 'open.bigmodel.cn')
      expect(new Headers(call[1]?.headers).get('Authorization')).toBe(`synthetic-${name}-key`)
      expect(JSON.stringify(result)).not.toContain(`synthetic-${name}-key`)
      expect(JSON.stringify(result)).not.toContain('synthetic account')
      expect(readFileSync(join(dir, '.zcode', 'v2', 'credentials.json'))).toEqual(before)
      expect(readdirSync(join(dir, '.zcode', 'v2')).sort()).toEqual([
        'credentials.json',
        'provider_config.json'
      ])
    }
  )

  it('reads a legacy cli config saved with a UTF-8 BOM', () => {
    legacy()
    const path = join(dir, '.zcode', 'cli', 'config.json')
    writeFileSync(path, `\uFEFF${readFileSync(path, 'utf8')}`)

    expect(readZcodeUsageCredentials({ credentialHost: host })).toMatchObject({
      status: 'ok',
      credentials: {
        apiKey: 'synthetic-legacy-key',
        quotaUrl: 'https://open.bigmodel.cn/api/monitor/usage/quota/limit'
      }
    })
  })

  it.each([
    'unsupported',
    'missing-selection',
    'future-schema',
    'invalid-json',
    'bad-ciphertext',
    'missing-key'
  ])('never substitutes legacy credentials for %s v2 state', async (kind) => {
    legacy()
    install()
    const path = join(dir, '.zcode', 'v2', 'provider_config.json')
    if (kind === 'unsupported') {
      writeFileSync(
        path,
        JSON.stringify({
          schemaVersion: 1,
          config: {
            defaultModelSelection: { providerId: 'account:zai-team-coding-plan', modelId: 'GLM' }
          }
        })
      )
    }
    if (kind === 'missing-selection') {
      writeFileSync(path, JSON.stringify({ schemaVersion: 1, config: {} }))
    }
    if (kind === 'future-schema') {
      writeFileSync(path, JSON.stringify({ schemaVersion: 2, config: {} }))
    }
    if (kind === 'invalid-json') {
      writeFileSync(path, 'not-json')
    }
    if (kind === 'bad-ciphertext') {
      writeFileSync(
        join(dir, '.zcode', 'v2', 'credentials.json'),
        JSON.stringify({
          'account-provider:account:zai-individual-coding-plan:identity': 'enc:v1:broken'
        })
      )
    }
    if (kind === 'missing-key') {
      writeFileSync(join(dir, '.zcode', 'v2', 'credentials.json'), '{}')
    }
    const result = await fetchZcodeRateLimits({ credentialHost: host })
    expect(['unavailable', 'error']).toContain(result.status)
    expect(result.session).toBeNull()
    expect(fetch).not.toHaveBeenCalled()
    expect(JSON.stringify(result)).not.toContain('synthetic-legacy-key')
  })

  it('honors custom secret and does not decrypt another host secret', () => {
    install()
    expect(readZcodeV2PlanCredential(host).status).toBe('ok')
    expect(
      readZcodeV2PlanCredential({
        ...host,
        env: { ...host.env, ZCODE_CREDENTIAL_SECRET: 'wrong-secret' }
      })
    ).toEqual({ status: 'error' })
  })

  it('accepts upstream plaintext compatibility and rejects header injection without a request', async () => {
    install()
    const path = join(dir, '.zcode', 'v2', 'credentials.json')
    const identityKey = 'account-provider:account:zai-individual-coding-plan:identity'
    const apiKey =
      'account-provider:coding-plan:account:zai-individual-coding-plan:account:synthetic:api-key'
    writeFileSync(
      path,
      JSON.stringify({ [identityKey]: 'synthetic', [apiKey]: 'synthetic-plain-key' })
    )
    expect(readZcodeV2PlanCredential(host)).toMatchObject({
      status: 'ok',
      apiKey: 'synthetic-plain-key'
    })
    writeFileSync(
      path,
      JSON.stringify({ [identityKey]: 'synthetic', [apiKey]: 'key\r\nInjected: value' })
    )
    expect((await fetchZcodeRateLimits({ credentialHost: host })).status).toBe('error')
    expect(fetch).not.toHaveBeenCalled()
  })

  it('uses execution-host identity, not data-directory identity, for the fallback cipher', () => {
    install('fallback-host')
    const fallback = { ...host, home: '/synthetic/home', env: { ZCODE_DATA_BASE_DIR: dir } }
    expect(readZcodeV2PlanCredential(fallback)).toMatchObject({
      status: 'ok',
      apiKey: 'synthetic-fallback-host-key'
    })
    for (const changed of [
      { home: '/other/home' },
      { platform: 'win32' },
      { username: 'other-user' }
    ]) {
      expect(readZcodeV2PlanCredential({ ...fallback, ...changed })).toEqual({ status: 'error' })
    }
  })

  it.each(['site', 'account', 'corrupt', 'network-error'])(
    'drops an in-flight quota when %s changes',
    async (change) => {
      install()
      vi.mocked(fetch).mockImplementationOnce(async () => {
        if (change === 'site') {
          install('bigmodel')
        } else if (change === 'account') {
          install('zai-other')
        } else {
          writeFileSync(join(dir, '.zcode', 'v2', 'credentials.json'), 'broken')
        }
        if (change === 'network-error') {
          throw new Error('Synthetic transport failure')
        }
        return quota()
      })
      const result = await fetchZcodeRateLimits({ credentialHost: host })
      expect(result.status).toBe('unavailable')
      expect(result.session).toBeNull()
    }
  )
})

describe('external v2 file boundaries', () => {
  it.each(['provider_config.json', 'credentials.json'])(
    'refuses oversized %s without legacy fallback',
    (name) => {
      install()
      legacy()
      const path = join(dir, '.zcode', 'v2', name)
      const record = JSON.parse(readFileSync(path, 'utf8'))
      record['unrelated'] = 'x'.repeat(4 * 1024 * 1024)
      writeFileSync(path, JSON.stringify(record))
      expect(readZcodeUsageCredentials({ credentialHost: host }).status).toBe('error')
    }
  )

  it.each(['provider_config.json', 'credentials.json'])('refuses a directory at %s', (name) => {
    install()
    const path = join(dir, '.zcode', 'v2', name)
    rmSync(path)
    mkdirSync(path)
    expect(readZcodeV2PlanCredential(host).status).toBe('error')
  })

  it.each([
    { access: { type: 'api-key', apiKey: 'synthetic-personal-key' } },
    { access: null },
    { api: { type: 'bad-api-type', baseUrl: 'invalid-url' } },
    { api: { baseUrl: 'https://valid.example' } },
    { visibility: 'hidden' }
  ])(
    'refuses unvalidated provider config %j without reading the vault or querying quota',
    async (personal) => {
      install('bigmodel')
      legacy()
      const path = join(dir, '.zcode', 'v2', 'provider_config.json')
      const config = JSON.parse(readFileSync(path, 'utf8'))
      config.config.providerConfigRules.providerRules = [
        { providerId: config.config.defaultModelSelection.providerId, config: personal }
      ]
      writeFileSync(path, JSON.stringify(config))
      rmSync(join(dir, '.zcode', 'v2', 'credentials.json'))
      expect(readZcodeUsageCredentials({ credentialHost: host }).status).toBe('unavailable')
      expect((await fetchZcodeRateLimits({ credentialHost: host })).status).toBe('unavailable')
      expect(fetch).not.toHaveBeenCalled()
      expect(readFileSync(path, 'utf8')).toBe(JSON.stringify(config))
      expect(
        (
          await fetchZcodeRateLimits({
            credentialHost: host,
            planCredential: {
              apiKey: 'synthetic-orca-key',
              baseUrl: 'https://api.z.ai'
            }
          })
        ).status
      ).toBe('ok')
    }
  )

  it('reports unsupported-rules reason and Settings hint when custom provider rules block a Coding Plan', async () => {
    install('bigmodel')
    legacy()
    const path = join(dir, '.zcode', 'v2', 'provider_config.json')
    const config = JSON.parse(readFileSync(path, 'utf8'))
    config.config.providerConfigRules.providerRules = [
      { providerId: 'custom:my-proxy', config: { api: { baseUrl: 'https://proxy.example' } } }
    ]
    writeFileSync(path, JSON.stringify(config))
    rmSync(join(dir, '.zcode', 'v2', 'credentials.json'))

    expect(readZcodeV2PlanCredential(host)).toEqual({
      status: 'unavailable',
      reason: 'unsupported-rules'
    })
    expect(readZcodeUsageCredentials({ credentialHost: host })).toEqual({
      status: 'unavailable',
      reason: 'unsupported-rules'
    })
    const blocked = await fetchZcodeRateLimits({ credentialHost: host })
    expect(blocked.status).toBe('unavailable')
    expect(blocked.error).toBe(
      'Orca cannot read ZCode Coding Plan credentials with custom provider or model rules. Save a GLM Coding Plan API key in Settings → AI Provider Accounts.'
    )
    expect(fetch).not.toHaveBeenCalled()

    // Non-Coding-Plan selections with custom rules keep the generic unavailable result.
    config.config.defaultModelSelection.providerId = 'custom:my-proxy'
    writeFileSync(path, JSON.stringify(config))
    expect(readZcodeV2PlanCredential(host)).toEqual({ status: 'unavailable' })
    expect((await fetchZcodeRateLimits({ credentialHost: host })).error).toBe(
      'ZCode Coding Plan credentials are not configured'
    )
  })
})

function sealV2(value: string, source: 'env' | 'os', secret: string): string {
  const key = createHash('sha256').update(secret).digest()
  const fingerprint = createHash('sha256').update(key).digest('hex').slice(0, 24)
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()])
  const payload = [iv, cipher.getAuthTag(), ciphertext]
    .map((p) => p.toString('base64url'))
    .join('.')
  return `enc:v2:${source}:${fingerprint}:${payload}`
}

describe('ZCode enc:v2 credentials and Team Coding Plan quota', () => {
  it('decrypts enc:v2:env credentials from env, explicit secret file, and private credential-secret', () => {
    install()
    const secret = '0123456789abcdef0123456789abcdef0123456789abcdef'
    const credsPath = join(dir, '.zcode', 'v2', 'credentials.json')
    const idKey = 'account-provider:account:zai-individual-coding-plan:identity'
    const apiKeyField =
      'account-provider:coding-plan:account:zai-individual-coding-plan:account:acct-v2:api-key'
    writeFileSync(
      credsPath,
      JSON.stringify({
        [idKey]: sealV2('acct-v2', 'env', secret),
        [apiKeyField]: sealV2('synthetic-v2-key', 'env', secret)
      })
    )
    const readWith = (env: NodeJS.ProcessEnv) =>
      readZcodeV2PlanCredential({
        ...host,
        platform: process.platform,
        env: { ZCODE_DATA_BASE_DIR: dir, ...env }
      })

    expect(readWith({ ZCODE_CREDENTIAL_SECRET: secret })).toMatchObject({
      status: 'ok',
      apiKey: 'synthetic-v2-key',
      baseUrl: 'https://api.z.ai'
    })
    expect(readWith({ ZCODE_CREDENTIAL_SECRET: 'wrong-secret-value' })).toEqual({ status: 'error' })

    const explicitFile = join(dir, 'explicit-secret')
    writeFileSync(explicitFile, secret)
    expect(readWith({ ZCODE_CREDENTIAL_SECRET_FILE: explicitFile })).toMatchObject({
      status: 'ok',
      apiKey: 'synthetic-v2-key'
    })
    expect(
      readWith({ ZCODE_CREDENTIAL_SECRET: secret, ZCODE_CREDENTIAL_SECRET_FILE: explicitFile })
    ).toEqual({ status: 'error' })

    const defaultSecretPath = join(dir, '.zcode', 'v2', 'credential-secret')
    writeFileSync(defaultSecretPath, secret, { mode: 0o600 })
    if (process.platform !== 'win32') {
      chmodSync(defaultSecretPath, 0o644)
      expect(readWith({})).toEqual({ status: 'error' })
      chmodSync(defaultSecretPath, 0o600)
    }
    expect(readWith({})).toMatchObject({ status: 'ok', apiKey: 'synthetic-v2-key' })
  })

  it('reports enc:v2:os and unknown enc prefixes as errors without falling back to plaintext or legacy config', async () => {
    install()
    legacy()
    const credsPath = join(dir, '.zcode', 'v2', 'credentials.json')
    const idKey = 'account-provider:account:zai-individual-coding-plan:identity'
    writeFileSync(
      credsPath,
      JSON.stringify({ [idKey]: sealV2('acct-os', 'os', '0123456789abcdef0123456789abcdef') })
    )
    expect(readZcodeV2PlanCredential(host)).toEqual({ status: 'error', reason: 'os-keychain' })
    const fetched = await fetchZcodeRateLimits({ credentialHost: host })
    expect(fetched.status).toBe('error')
    expect(fetched.error).toContain('OS keychain')
    expect(fetch).not.toHaveBeenCalled()

    writeFileSync(credsPath, JSON.stringify({ [idKey]: 'enc:v3:future:payload' }))
    expect(readZcodeV2PlanCredential(host)).toEqual({ status: 'error' })
  })
})
