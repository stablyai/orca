import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { _resetSecretStoreForTests, setSecretStore } from '../../shared/secure-storage/secret-store'
import { setMainHttpClient } from '../network/http-client'
import { connect, disconnect, getStatus, testConnection } from './client'
import { createFakeNotionApi, FAKE_NOTION_TOKEN } from './fake-notion-api.test-fixture'
import { collectNotionPages } from './notion-request'

const flip = (bytes: Buffer): Buffer => Buffer.from(bytes.map((byte) => byte ^ 0x5a))

describe('Notion connection', () => {
  let home: string

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'orca-notion-'))
    vi.stubEnv('HOME', home)
    vi.stubEnv('USERPROFILE', home)
    // Stands in for safeStorage so no test reaches the OS keychain.
    setSecretStore({
      isEncryptionAvailable: () => true,
      encryptString: (plain) => flip(Buffer.from(plain)),
      decryptString: (cipher) => flip(cipher).toString(),
      describeProtectionGap: () => null
    })
  })

  afterEach(() => {
    setMainHttpClient(null)
    _resetSecretStoreForTests()
    vi.unstubAllEnvs()
    rmSync(home, { recursive: true, force: true })
  })

  it('never returns the token or writes it unsealed', async () => {
    setMainHttpClient(createFakeNotionApi().client)

    const results = [
      await connect({ token: FAKE_NOTION_TOKEN }),
      await getStatus(),
      await testConnection(),
      await connect({ token: `${FAKE_NOTION_TOKEN}\nsecond-line` })
    ]

    expect(results[0]).toEqual({
      ok: true,
      workspace: {
        botId: 'fake-bot-id',
        botName: 'Fake Integration',
        workspaceName: 'Fake Workspace'
      }
    })
    expect(results[3]).toEqual({
      ok: false,
      error: 'Enter a valid Notion internal integration token.'
    })
    expect(JSON.stringify(results)).not.toContain(FAKE_NOTION_TOKEN)
    for (const file of readdirSync(join(home, '.orca'))) {
      expect(readFileSync(join(home, '.orca', file), 'utf-8')).not.toContain(FAKE_NOTION_TOKEN)
    }
    await disconnect()
    expect(await getStatus()).toEqual({ connected: false, workspace: null })
    expect(readdirSync(join(home, '.orca'))).toEqual([])
  })

  it('stores nothing for a rejected token', async () => {
    setMainHttpClient(createFakeNotionApi().client)

    expect(await connect({ token: 'ntn_wrong' })).toEqual({
      ok: false,
      error: 'Notion rejected the integration token. Check it and connect again.'
    })
    expect(await getStatus()).toEqual({ connected: false, workspace: null })
  })

  it('follows cursors across pages and waits out Retry-After', async () => {
    const fake = createFakeNotionApi({ pageCount: 5 })
    setMainHttpClient(fake.client)
    fake.failNext({ status: 429, code: 'rate_limited', retryAfter: '2' })
    const sleep = vi.fn(async () => {})

    const { results, truncated } = await collectNotionPages<{ id: string }>(
      FAKE_NOTION_TOKEN,
      '/v1/search',
      { method: 'POST', sleep }
    )

    expect(results.map((page) => page.id)).toEqual([
      'fake-page-1',
      'fake-page-2',
      'fake-page-3',
      'fake-page-4',
      'fake-page-5'
    ])
    expect(truncated).toBe(false)
    expect(sleep.mock.calls).toEqual([[2000]])
  })

  it('gives up after three rate-limit retries', async () => {
    const fake = createFakeNotionApi()
    setMainHttpClient(fake.client)
    const limited = { status: 429, code: 'rate_limited', retryAfter: '0' }
    fake.failNext(limited, limited, limited, limited)

    await expect(collectNotionPages(FAKE_NOTION_TOKEN, '/v1/users')).rejects.toMatchObject({
      status: 429,
      code: 'rate_limited'
    })
    expect(fake.requests).toHaveLength(4)
  })
})
