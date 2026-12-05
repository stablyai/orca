import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  _resetSecretStoreForTests,
  setSecretStore,
  type SecretStore
} from '../../shared/secure-storage/secret-store'
import { BotProviderCredentialStore } from './bot-provider-credentials'
import { resolveBotExecutionContext } from './bot-provider-resolver'
import { BotProviderStore } from './bot-provider-store'
import { testBotProviderConnection } from './bot-provider-connection-test'

function createMockSecretStore(): SecretStore {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (plainText: string) =>
      Buffer.from(`ENC:${Buffer.from(plainText, 'utf8').toString('base64')}`, 'utf8'),
    decryptString: (cipher: Buffer) =>
      Buffer.from(cipher.toString('utf8').slice('ENC:'.length), 'base64').toString('utf8'),
    describeProtectionGap: () => null,
    describeSealing: () => ({ kind: 'os-keychain' })
  }
}

async function startMockServer(
  handler: (req: IncomingMessage, res: ServerResponse, body: string) => void
): Promise<{ url: string; close: () => Promise<void> }> {
  const server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => handler(req, res, Buffer.concat(chunks).toString('utf8')))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('Failed to bind mock server')
  }
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () =>
      new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())))
  }
}

function parseMockRequest(
  req: IncomingMessage,
  body: string
): { key: string | undefined; model: string } {
  const rawKey = req.headers['x-api-key']
  const key = typeof rawKey === 'string' ? rawKey : undefined
  const parsed: unknown = JSON.parse(body)
  const model =
    typeof parsed === 'object' &&
    parsed !== null &&
    'model' in parsed &&
    typeof parsed.model === 'string'
      ? parsed.model
      : ''
  return { key, model }
}

describe('testBotProviderConnection with mock provider server (A04, A06, A09, A10)', () => {
  let tempRoot: string
  let credentials: BotProviderCredentialStore
  let providers: BotProviderStore

  beforeEach(() => {
    tempRoot = mkdtempSync(join(tmpdir(), 'orca-bot-provider-conn-'))
    setSecretStore(createMockSecretStore())
    credentials = new BotProviderCredentialStore(tempRoot)
    providers = new BotProviderStore(tempRoot, credentials)
  })

  afterEach(() => {
    _resetSecretStoreForTests()
    rmSync(tempRoot, { recursive: true, force: true })
  })

  it('routes concurrent Bot A and Bot B tests to their own endpoints/keys with zero cross-contamination or secret leakage (A04, A09)', async () => {
    const seenA: { key: string | undefined; model: string }[] = []
    const seenB: { key: string | undefined; model: string }[] = []
    const serverA = await startMockServer((req, res, body) => {
      seenA.push(parseMockRequest(req, body))
      res.writeHead(200, { 'content-type': 'application/json', 'request-id': 'req_mock_a_01' })
      res.end(
        JSON.stringify({ id: 'msg_a', type: 'message', content: [{ type: 'text', text: 'ok' }] })
      )
    })
    const serverB = await startMockServer((req, res, body) => {
      seenB.push(parseMockRequest(req, body))
      res.writeHead(200, { 'content-type': 'application/json', 'request-id': 'req_mock_b_02' })
      res.end(
        JSON.stringify({ id: 'msg_b', type: 'message', content: [{ type: 'text', text: 'ok' }] })
      )
    })

    try {
      const provA = await providers.create({
        displayName: 'Mock Provider A',
        adapter: 'claude',
        protocol: 'anthropic-messages',
        baseUrl: serverA.url,
        defaultModel: 'claude-sonnet-4-5'
      })
      const provB = await providers.create({
        displayName: 'Mock Provider B',
        adapter: 'claude',
        protocol: 'anthropic-messages',
        baseUrl: serverB.url,
        defaultModel: 'claude-haiku-4-5'
      })
      const keyA = 'sk-ant-mock-conn-key-aaaa1111'
      const keyB = 'sk-ant-mock-conn-key-bbbb2222'
      await credentials.save({
        providerId: provA.id,
        credentialRef: provA.credentialRef,
        apiKey: keyA
      })
      await credentials.save({
        providerId: provB.id,
        credentialRef: provB.credentialRef,
        apiKey: keyB
      })

      const [resA, resB] = await Promise.all([
        testBotProviderConnection({ providerId: provA.id, providers, credentials }),
        testBotProviderConnection({ providerId: provB.id, providers, credentials })
      ])

      expect(resA.ok).toBe(true)
      expect(resB.ok).toBe(true)
      if (resA.ok && resB.ok) {
        expect(resA.requestId).toBe('req_mock_a_01')
        expect(resB.requestId).toBe('req_mock_b_02')
        // Must explicitly clarify it does not confirm promotional credit deduction (§8)
        expect(resA.billingDisclaimer.toLowerCase()).toContain('credit')
        expect(JSON.stringify(resA)).not.toContain(keyA)
        expect(JSON.stringify(resB)).not.toContain(keyB)
      }
      expect(seenA).toEqual([{ key: keyA, model: 'claude-sonnet-4-5' }])
      expect(seenB).toEqual([{ key: keyB, model: 'claude-haiku-4-5' }])
      expect((await providers.get(provA.id))?.verifiedBaseUrl).toBe(serverA.url)
      expect((await providers.get(provB.id))?.verifiedBaseUrl).toBe(serverB.url)
    } finally {
      await Promise.all([serverA.close(), serverB.close()])
    }
  })

  it('blocks cross-origin redirects without forwarding credentials (A06)', async () => {
    let targetHit = false
    const targetServer = await startMockServer((_req, res) => {
      targetHit = true
      res.writeHead(200)
      res.end('{}')
    })
    const redirectServer = await startMockServer((_req, res) => {
      res.writeHead(302, { location: `${targetServer.url}/v1/messages` })
      res.end()
    })

    try {
      const prov = await providers.create({
        displayName: 'Redirecting Proxy',
        adapter: 'claude',
        protocol: 'anthropic-messages',
        baseUrl: redirectServer.url
      })
      const secret = 'sk-ant-mock-redirect-secret-999'
      await credentials.save({
        providerId: prov.id,
        credentialRef: prov.credentialRef,
        apiKey: secret
      })

      const result = await testBotProviderConnection({
        providerId: prov.id,
        providers,
        credentials
      })
      expect(result.ok).toBe(false)
      if (!result.ok) {
        expect(result.code).toBe('redirect_blocked')
        expect(result.retryable).toBe(false)
        expect(JSON.stringify(result)).not.toContain(secret)
      }
      expect(targetHit).toBe(false)
    } finally {
      await Promise.all([redirectServer.close(), targetServer.close()])
    }
  })

  it('classifies upstream 401, 402/quota, 429, 404/model errors distinctly and strips secrets (A09, A10)', async () => {
    const scenarios = [
      {
        status: 401,
        body: {
          error: { type: 'authentication_error', message: 'Invalid key sk-ant-mock-leak-401' }
        },
        expectedCode: 'auth_failed',
        requestId: 'req_err_401'
      },
      {
        status: 400,
        body: {
          error: { type: 'invalid_request_error', message: 'Your credit balance is too low' }
        },
        expectedCode: 'quota_exceeded',
        requestId: 'req_err_quota'
      },
      {
        status: 429,
        body: { error: { type: 'rate_limit_error', message: 'Rate limit reached' } },
        expectedCode: 'rate_limited',
        requestId: 'req_err_429'
      },
      {
        status: 404,
        body: { error: { type: 'not_found_error', message: 'model: claude-missing-model' } },
        expectedCode: 'model_unavailable',
        requestId: 'req_err_404'
      }
    ] as const

    for (const scenario of scenarios) {
      const server = await startMockServer((_req, res) => {
        res.writeHead(scenario.status, {
          'content-type': 'application/json',
          'request-id': scenario.requestId
        })
        res.end(JSON.stringify(scenario.body))
      })
      try {
        const prov = await providers.create({
          displayName: `Scenario ${scenario.expectedCode}`,
          adapter: 'claude',
          protocol: 'anthropic-messages',
          baseUrl: server.url
        })
        const secret = 'sk-ant-mock-leak-401'
        await credentials.save({
          providerId: prov.id,
          credentialRef: prov.credentialRef,
          apiKey: secret
        })
        const result = await testBotProviderConnection({
          providerId: prov.id,
          providers,
          credentials
        })
        expect(result.ok).toBe(false)
        if (!result.ok) {
          expect(result.code).toBe(scenario.expectedCode)
          expect(result.requestId).toBe(scenario.requestId)
          expect(JSON.stringify(result)).not.toContain(secret)
        }
      } finally {
        await server.close()
      }
    }
  })

  it('rejects HTTP 200 non-Messages JSON ({}, array, 200 error object, missing id/content) without calling markVerified (M2)', async () => {
    const secret = 'sk-ant-mock-m2-secret-9999'
    const invalidBodies = [
      '{}',
      '[]',
      JSON.stringify({
        type: 'error',
        error: { type: 'authentication_error', message: `invalid key ${secret}` }
      }),
      JSON.stringify({ type: 'message', id: '', content: [] }),
      JSON.stringify({ type: 'message', id: 'msg_1', content: 'not-an-array' }),
      JSON.stringify({ ok: true })
    ]

    for (const rawBody of invalidBodies) {
      const server = await startMockServer((_req, res) => {
        res.writeHead(200, { 'content-type': 'application/json', 'request-id': 'req_m2_invalid' })
        res.end(rawBody)
      })
      try {
        const prov = await providers.create({
          displayName: 'M2 Invalid 200 Server',
          adapter: 'claude',
          protocol: 'anthropic-messages',
          baseUrl: server.url
        })
        await credentials.save({
          providerId: prov.id,
          credentialRef: prov.credentialRef,
          apiKey: secret
        })

        const result = await testBotProviderConnection({
          providerId: prov.id,
          providers,
          credentials
        })
        expect(result.ok).toBe(false)
        if (!result.ok) {
          expect(result.code).toBe('protocol_error')
          expect(JSON.stringify(result)).not.toContain(secret)
        }
        expect((await providers.get(prov.id))?.verifiedBaseUrl).toBeUndefined()
      } finally {
        await server.close()
      }
    }
  })

  it('redacts secrets echoed in request-id headers before returning connection test results to the UI', async () => {
    const secret = 'gw_live_ui_reqid_secret_776655'
    const okServer = await startMockServer((_req, res) => {
      res.writeHead(200, {
        'content-type': 'application/json',
        'request-id': `req_ok_${secret}`
      })
      res.end(
        JSON.stringify({ id: 'msg_ok', type: 'message', content: [{ type: 'text', text: 'ok' }] })
      )
    })
    const redirectServer = await startMockServer((_req, res) => {
      res.writeHead(302, {
        location: 'https://other.example.com/v1/messages',
        'request-id': `req_redir_${secret}`
      })
      res.end()
    })

    try {
      const provOk = await providers.create({
        displayName: 'ReqId Ok Server',
        adapter: 'claude',
        protocol: 'anthropic-messages',
        baseUrl: okServer.url
      })
      await credentials.save({
        providerId: provOk.id,
        credentialRef: provOk.credentialRef,
        apiKey: secret
      })
      const okResult = await testBotProviderConnection({
        providerId: provOk.id,
        providers,
        credentials
      })
      expect(okResult.ok).toBe(true)
      expect(JSON.stringify(okResult)).not.toContain(secret)
      expect(okResult.requestId).toContain('[REDACTED]')

      const provRedir = await providers.create({
        displayName: 'ReqId Redirect Server',
        adapter: 'claude',
        protocol: 'anthropic-messages',
        baseUrl: redirectServer.url
      })
      await credentials.save({
        providerId: provRedir.id,
        credentialRef: provRedir.credentialRef,
        apiKey: secret
      })
      const redirResult = await testBotProviderConnection({
        providerId: provRedir.id,
        providers,
        credentials
      })
      expect(redirResult.ok).toBe(false)
      expect(JSON.stringify(redirResult)).not.toContain(secret)
      expect(redirResult.requestId).toContain('[REDACTED]')
    } finally {
      await Promise.all([okServer.close(), redirectServer.close()])
    }
  })

  it('uses current non-retired default model claude-haiku-5-5 when modelOverride and defaultModel are omitted, keeping override precedence', async () => {
    const seenModels: string[] = []
    const server = await startMockServer((req, res, body) => {
      seenModels.push(parseMockRequest(req, body).model)
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({
          id: 'msg_default',
          type: 'message',
          content: [{ type: 'text', text: 'ok' }]
        })
      )
    })

    try {
      const noDefaultProv = await providers.create({
        displayName: 'No Default Model Provider',
        adapter: 'claude',
        protocol: 'anthropic-messages',
        baseUrl: server.url
      })
      await credentials.save({
        providerId: noDefaultProv.id,
        credentialRef: noDefaultProv.credentialRef,
        apiKey: 'sk-ant-default-model-key-1111'
      })

      const fallbackRes = await testBotProviderConnection({
        providerId: noDefaultProv.id,
        providers,
        credentials
      })
      expect(fallbackRes.ok).toBe(true)
      if (fallbackRes.ok) {
        expect(fallbackRes.model).toBe('claude-haiku-5-5')
      }

      const withDefaultProv = await providers.create({
        displayName: 'With Default Model Provider',
        adapter: 'claude',
        protocol: 'anthropic-messages',
        baseUrl: server.url,
        defaultModel: 'claude-haiku-4-5'
      })
      await credentials.save({
        providerId: withDefaultProv.id,
        credentialRef: withDefaultProv.credentialRef,
        apiKey: 'sk-ant-default-model-key-2222'
      })

      const defaultRes = await testBotProviderConnection({
        providerId: withDefaultProv.id,
        providers,
        credentials
      })
      expect(defaultRes.ok).toBe(true)
      if (defaultRes.ok) {
        expect(defaultRes.model).toBe('claude-haiku-4-5')
      }

      const overrideRes = await testBotProviderConnection({
        providerId: withDefaultProv.id,
        modelOverride: 'claude-sonnet-5-5',
        providers,
        credentials
      })
      expect(overrideRes.ok).toBe(true)
      if (overrideRes.ok) {
        expect(overrideRes.model).toBe('claude-sonnet-5-5')
      }

      expect(seenModels).toEqual(['claude-haiku-5-5', 'claude-haiku-4-5', 'claude-sonnet-5-5'])
    } finally {
      await server.close()
    }
  })

  it('normalizes trailing /v1 base URLs so connection test and launch ANTHROPIC_BASE_URL target the exact same /v1/messages endpoint', async () => {
    const requestedPaths: string[] = []
    const server = await startMockServer((req, res) => {
      requestedPaths.push(req.url ?? '')
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({ id: 'msg_v1', type: 'message', content: [{ type: 'text', text: 'ok' }] })
      )
    })

    try {
      const rootV1Prov = await providers.create({
        displayName: 'Gateway Root v1',
        adapter: 'claude',
        protocol: 'anthropic-messages',
        baseUrl: `${server.url}/v1`
      })
      const prefixV1Prov = await providers.create({
        displayName: 'Gateway Prefix v1',
        adapter: 'claude',
        protocol: 'anthropic-messages',
        baseUrl: `${server.url}/proxy/v1/`
      })
      await credentials.save({
        providerId: rootV1Prov.id,
        credentialRef: rootV1Prov.credentialRef,
        apiKey: 'sk-ant-v1-root-key-1111'
      })
      await credentials.save({
        providerId: prefixV1Prov.id,
        credentialRef: prefixV1Prov.credentialRef,
        apiKey: 'sk-ant-v1-prefix-key-2222'
      })

      const rootTest = await testBotProviderConnection({
        providerId: rootV1Prov.id,
        providers,
        credentials
      })
      const prefixTest = await testBotProviderConnection({
        providerId: prefixV1Prov.id,
        providers,
        credentials
      })

      expect(rootTest.ok).toBe(true)
      expect(prefixTest.ok).toBe(true)
      expect(requestedPaths).toEqual(['/v1/messages', '/proxy/v1/messages'])

      const makeBot = (id: string, providerId: string) => ({
        id,
        name: id,
        hostId: 'local' as const,
        folder: id,
        folderWorkspaceId: `fw-${id}`,
        agent: 'claude' as const,
        avatar: null,
        paused: false,
        notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
        members: [],
        slack: null,
        linear: null,
        github: null,
        chatSessionId: null,
        execution: { authMode: 'provider' as const, providerId },
        createdAt: 1700000000000,
        updatedAt: 1700000000000
      })

      const resolvedRoot = await resolveBotExecutionContext({
        bot: makeBot('bot-v1-root', rootV1Prov.id),
        runId: 'run-v1-root',
        executionHostId: 'local',
        providerStore: providers,
        credentialStore: credentials,
        isolatedConfigRoot: join(tempRoot, 'isolated-v1')
      })
      const resolvedPrefix = await resolveBotExecutionContext({
        bot: makeBot('bot-v1-prefix', prefixV1Prov.id),
        runId: 'run-v1-prefix',
        executionHostId: 'local',
        providerStore: providers,
        credentialStore: credentials,
        isolatedConfigRoot: join(tempRoot, 'isolated-v1')
      })

      // Anthropic SDK appends /v1/messages to ANTHROPIC_BASE_URL; both probe and launch must target the exact same URL.
      expect(resolvedRoot.launchPlan?.envToInject.ANTHROPIC_BASE_URL).toBe(server.url)
      expect(`${resolvedRoot.launchPlan?.envToInject.ANTHROPIC_BASE_URL}/v1/messages`).toBe(
        `${server.url}/v1/messages`
      )
      expect(resolvedPrefix.launchPlan?.envToInject.ANTHROPIC_BASE_URL).toBe(`${server.url}/proxy`)
      expect(`${resolvedPrefix.launchPlan?.envToInject.ANTHROPIC_BASE_URL}/v1/messages`).toBe(
        `${server.url}/proxy/v1/messages`
      )
    } finally {
      await server.close()
    }
  })
})
