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
import { buildSync } from 'esbuild'
import { runProcess } from '@orca/process-host'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readZcodeV2PlanCredential, type ZcodeCredentialHost } from './zcode-v2-plan-credentials'
import { readZcodeUsageCredentials } from '../rate-limits/providers/zcode/zcode-usage-credentials'
import { fetchZcodeRateLimits } from '../rate-limits/providers/zcode/zcode-usage-fetcher'

vi.mock('../network/http-client', () => ({ getMainHttpClient: () => ({ fetch }) }))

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
      expect(await readZcodeV2PlanCredential(host)).toMatchObject({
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

  it('reads v2 provider_config.json and credentials.json saved with a UTF-8 BOM', async () => {
    install('zai')
    for (const name of ['provider_config.json', 'credentials.json']) {
      const path = join(dir, '.zcode', 'v2', name)
      writeFileSync(path, `\uFEFF${readFileSync(path, 'utf8')}`)
    }

    expect(await readZcodeV2PlanCredential(host)).toMatchObject({
      status: 'ok',
      apiKey: 'synthetic-zai-key'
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

  it('honors custom secret and does not decrypt another host secret', async () => {
    install()
    expect((await readZcodeV2PlanCredential(host)).status).toBe('ok')
    expect(
      await readZcodeV2PlanCredential({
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
    expect(await readZcodeV2PlanCredential(host)).toMatchObject({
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

  it('uses execution-host identity, not data-directory identity, for the fallback cipher', async () => {
    install('fallback-host')
    const fallback = { ...host, home: '/synthetic/home', env: { ZCODE_DATA_BASE_DIR: dir } }
    expect(await readZcodeV2PlanCredential(fallback)).toMatchObject({
      status: 'ok',
      apiKey: 'synthetic-fallback-host-key'
    })
    for (const changed of [
      { home: '/other/home' },
      { platform: 'win32' },
      { username: 'other-user' }
    ]) {
      expect(await readZcodeV2PlanCredential({ ...fallback, ...changed })).toEqual({
        status: 'error'
      })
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
    async (name) => {
      install()
      legacy()
      const path = join(dir, '.zcode', 'v2', name)
      const record = JSON.parse(readFileSync(path, 'utf8'))
      record['unrelated'] = 'x'.repeat(4 * 1024 * 1024)
      writeFileSync(path, JSON.stringify(record))
      expect((await readZcodeUsageCredentials({ credentialHost: host })).status).toBe('error')
    }
  )

  it.each(['provider_config.json', 'credentials.json'])(
    'refuses a directory at %s',
    async (name) => {
      install()
      const path = join(dir, '.zcode', 'v2', name)
      rmSync(path)
      mkdirSync(path)
      expect((await readZcodeV2PlanCredential(host)).status).toBe('error')
    }
  )

  it.skipIf(process.platform === 'win32').each([
    { name: 'provider_config.json', replace: false },
    { name: 'credentials.json', replace: false },
    { name: 'provider_config.json', replace: true },
    { name: 'credentials.json', replace: true }
  ])(
    'settles FIFO $name with replacement $replace in a timeout-fenced child',
    async ({ name, replace }) => {
      install()
      const path = join(dir, '.zcode', 'v2', name)
      const fifoPath = replace ? join(dir, 'replacement.fifo') : path
      if (!replace) {
        rmSync(path)
      }
      expect((await runProcess({ program: 'mkfifo', args: [fifoPath] })).code).toBe(0)
      const bundle = buildSync({
        entryPoints: [join(import.meta.dirname, 'zcode-v2-plan-credentials.ts')],
        bundle: true,
        platform: 'node',
        format: 'cjs',
        write: false
      }).outputFiles[0]!.text
      const setup = replace
        ? `const fs=require('node:fs/promises'),originalStat=fs.stat;fs.stat=async(path,...args)=>{const evidence=await originalStat(path,...args);if(path===${JSON.stringify(path)})await fs.rename(${JSON.stringify(fifoPath)},path);return evidence};`
        : ''
      const script = join(dir, 'read.cjs')
      writeFileSync(
        script,
        `${bundle}\n${setup}\nmodule.exports.readZcodeV2PlanCredential(${JSON.stringify(host)}).then(result=>console.log(result.status))`
      )
      const result = await runProcess({
        program: process.execPath,
        args: [script],
        timeoutMs: 2000
      })
      expect(result.timedOut).toBe(false)
      expect(result.code).toBe(0)
      expect(result.stdout.trim()).toBe('error')
    }
  )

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
      expect((await readZcodeUsageCredentials({ credentialHost: host })).status).toBe('unavailable')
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
  it('decrypts enc:v2:env credentials from env, explicit secret file, and private credential-secret', async () => {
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

    expect(await readWith({ ZCODE_CREDENTIAL_SECRET: secret })).toMatchObject({
      status: 'ok',
      apiKey: 'synthetic-v2-key',
      baseUrl: 'https://api.z.ai'
    })
    expect(await readWith({ ZCODE_CREDENTIAL_SECRET: 'wrong-secret-value' })).toEqual({
      status: 'error'
    })

    const explicitFile = join(dir, 'explicit-secret')
    writeFileSync(explicitFile, secret)
    expect(await readWith({ ZCODE_CREDENTIAL_SECRET_FILE: explicitFile })).toMatchObject({
      status: 'ok',
      apiKey: 'synthetic-v2-key'
    })
    expect(
      await readWith({
        ZCODE_CREDENTIAL_SECRET: secret,
        ZCODE_CREDENTIAL_SECRET_FILE: explicitFile
      })
    ).toEqual({ status: 'error' })

    const defaultSecretPath = join(dir, '.zcode', 'v2', 'credential-secret')
    writeFileSync(defaultSecretPath, secret, { mode: 0o600 })
    if (process.platform !== 'win32') {
      chmodSync(defaultSecretPath, 0o644)
      expect(await readWith({})).toEqual({ status: 'error' })
      chmodSync(defaultSecretPath, 0o600)
    }
    expect(await readWith({})).toMatchObject({ status: 'ok', apiKey: 'synthetic-v2-key' })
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
    expect(await readZcodeV2PlanCredential(host)).toEqual({
      status: 'error',
      reason: 'os-keychain'
    })
    const fetched = await fetchZcodeRateLimits({ credentialHost: host })
    expect(fetched.status).toBe('error')
    expect(fetched.error).toContain('OS keychain')
    expect(fetch).not.toHaveBeenCalled()

    writeFileSync(credsPath, JSON.stringify({ [idKey]: 'enc:v3:future:payload' }))
    expect(await readZcodeV2PlanCredential(host)).toEqual({ status: 'error' })
  })

  it('discovers Team Coding Plan scope, preserves cache on 429, invalidates on 401, and advances past 3 projects', async () => {
    const noPlan = () =>
      new Response(JSON.stringify({ code: 500, msg: '当前用户不存在coding plan', success: false }))
    const fetchMock = vi.mocked(fetch)
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input)
      const headers = new Headers(init?.headers)
      if (url.endsWith('/quota/limit')) {
        return noPlan()
      }
      if (url.endsWith('/getCustomerInfo')) {
        return new Response(
          JSON.stringify({
            code: 200,
            data: {
              organizations: [
                {
                  organizationId: 'org-1',
                  projects: [
                    { projectId: 'proj-personal', projectType: 1 },
                    { projectId: 'proj-team', projectType: 2 }
                  ]
                }
              ]
            }
          })
        )
      }
      if (
        url.endsWith('/quota/limit?type=2') &&
        headers.get('bigmodel-organization') === 'org-1' &&
        headers.get('bigmodel-project') === 'proj-team'
      ) {
        return new Response(
          JSON.stringify({
            code: 200,
            success: true,
            data: {
              level: 'pro',
              limits: [
                { type: 'CREDIT_LIMIT', unit: 3, number: 5, percentage: 25 },
                { type: 'CREDIT_LIMIT', unit: 6, number: 1, percentage: 40 }
              ]
            }
          })
        )
      }
      return new Response('unexpected', { status: 404 })
    })

    const teamCred = { apiKey: 'synthetic-team-plan-key-1', baseUrl: 'https://api.z.ai' }
    expect(await fetchZcodeRateLimits({ planCredential: teamCred })).toMatchObject({
      status: 'ok',
      planType: 'pro',
      session: { usedPercent: 25 },
      weekly: { usedPercent: 40 }
    })
    expect(fetchMock).toHaveBeenCalledTimes(3)

    fetchMock.mockClear()
    expect((await fetchZcodeRateLimits({ planCredential: teamCred })).status).toBe('ok')
    expect(fetchMock).toHaveBeenCalledTimes(1)

    fetchMock.mockClear()
    fetchMock.mockResolvedValueOnce(
      new Response('slow down', { status: 429, headers: { 'Retry-After': '120' } })
    )
    const limited = await fetchZcodeRateLimits({ planCredential: teamCred })
    expect(limited.usageMetadata?.failureKind).toBe('rate-limited')
    expect(limited.usageMetadata?.retryAtMs).toBeGreaterThan(0)
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // Subsequent healthy read still uses the cached team scope in 1 request.
    fetchMock.mockClear()
    expect((await fetchZcodeRateLimits({ planCredential: teamCred })).status).toBe('ok')
    expect(fetchMock).toHaveBeenCalledTimes(1)

    fetchMock.mockImplementation(async (input) =>
      String(input).endsWith('/quota/limit')
        ? noPlan()
        : new Response(JSON.stringify({ code: 401, success: false }), { status: 401 })
    )
    expect((await fetchZcodeRateLimits({ planCredential: teamCred })).error).toContain('(401)')

    // Verify 401 actually evicted the cached team scope: personal quota must win over team quota.
    fetchMock.mockImplementation(async (input) => {
      const url = String(input)
      return new Response(
        JSON.stringify({
          code: 200,
          success: true,
          data: {
            limits: [
              {
                type: 'CREDIT_LIMIT',
                unit: 3,
                number: 5,
                percentage: url.includes('type=2') ? 88 : 12
              }
            ]
          }
        })
      )
    })
    expect(await fetchZcodeRateLimits({ planCredential: teamCred })).toMatchObject({
      status: 'ok',
      session: { usedPercent: 12 }
    })

    // Multi-project cursor advances past the first 3 candidates on the next refresh.
    const multiCred = { apiKey: 'synthetic-team-plan-key-4proj', baseUrl: 'https://api.z.ai' }
    const projects = ['p1', 'p2', 'p3', 'p4'].map((projectId) => ({ projectId, projectType: 2 }))
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input)
      if (url.endsWith('/getCustomerInfo')) {
        return new Response(
          JSON.stringify({
            code: 200,
            data: { organizations: [{ organizationId: 'o', projects }] }
          })
        )
      }
      if (
        url.endsWith('/quota/limit?type=2') &&
        new Headers(init?.headers).get('bigmodel-project') === 'p4'
      ) {
        return new Response(
          JSON.stringify({
            code: 200,
            success: true,
            data: { limits: [{ type: 'CREDIT_LIMIT', unit: 3, number: 5, percentage: 15 }] }
          })
        )
      }
      return noPlan()
    })
    expect((await fetchZcodeRateLimits({ planCredential: multiCred })).status).toBe('error')
    expect((await fetchZcodeRateLimits({ planCredential: multiCred })).session?.usedPercent).toBe(
      15
    )
  })
})
