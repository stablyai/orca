import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setMainHttpClient } from '../../../network/http-client'
import SyncDatabase from '../../../sqlite/sync-database'
import type { OpenCodeGoApiKeyResolution } from './opencode-go-api-key-source'
import { fetchOpenCodeGoUsage } from './opencode-go-usage-source-selection'
import type * as UsageFetcher from './opencode-go-usage-fetcher'

const readerWorker = vi.hoisted(() => ({ crash: false }))
const cookieFetchSpy = vi.hoisted(() =>
  vi.fn(async () => ({ provider: 'opencode-go', status: 'ok', error: null }))
)

// The real reader client and handler behind an in-process worker instead of the built worker bundle.
vi.mock('../../../foreign-sqlite-readers/foreign-sqlite-reader-spawn', async () => {
  const { ForeignSqliteReaderClient } =
    await import('../../../foreign-sqlite-readers/foreign-sqlite-reader-client')
  const { handleForeignSqliteReaderRequest } =
    await import('../../../foreign-sqlite-readers/foreign-sqlite-reader-dispatch')
  const { inProcessWorker } = await import('../../../worker-threads/in-process-worker.test-fixture')
  const worker = inProcessWorker(handleForeignSqliteReaderRequest)
  worker.controls.crashesOn = () => readerWorker.crash
  const client = new ForeignSqliteReaderClient({ workerFactory: worker.factory, log: () => {} })
  return { readOpenCodeGoCredential: (path: string) => client.readOpenCodeGoCredential(path) }
})

const detectBackend = vi.hoisted(() => vi.fn(async (): Promise<unknown> => null))
vi.mock('../../../opencode/accounts/opencode-credential-backend', () => ({
  detectOpenCodeCredentialBackend: detectBackend
}))

vi.mock('./opencode-go-usage-fetcher', async (importOriginal) => ({
  ...(await importOriginal<typeof UsageFetcher>()),
  fetchOpenCodeGoRateLimits: cookieFetchSpy
}))

// OpenCode 2's credential table (packages/core/src/database/migration/20260611192811_lush_chimera.ts).
const CREDENTIAL_TABLE = `
  CREATE TABLE credential (
    id text PRIMARY KEY, integration_id text, label text NOT NULL, value text NOT NULL,
    connector_id text, method_id text, active integer,
    time_created integer NOT NULL, time_updated integer NOT NULL
  );
`
const USAGE_BODY = JSON.stringify({
  usage: {
    rolling: { percent: 12.5, resetsAt: '2026-11-27T00:00:00.000Z' },
    weekly: { percent: 40, resetsAt: '2026-12-01T00:00:00.000Z' },
    monthly: { percent: 7, resetsAt: '2026-12-26T00:00:00.000Z' }
  }
})
const ENTITLEMENT_BODY = JSON.stringify({
  type: 'error',
  error: { type: 'EntitlementError', message: 'OpenCode Go subscription required.' }
})

let root: string
let environment: NodeJS.ProcessEnv
let requests: Headers[]
let nextResponse: { status: number; body: string }

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-opencode-go-console-')))
  environment = { XDG_DATA_HOME: root, PI_CODING_AGENT_DIR: root }
  mkdirSync(join(root, 'opencode'))
  requests = []
  readerWorker.crash = false
  nextResponse = { status: 200, body: USAGE_BODY }
  setMainHttpClient({
    fetch: async (_url, init) => {
      requests.push(new Headers(init?.headers))
      return new Response(nextResponse.body, {
        status: nextResponse.status,
        headers: { 'Content-Type': 'application/json' }
      })
    },
    proxySession: () => null
  })
})

afterEach(() => {
  setMainHttpClient(null)
  rmSync(root, { recursive: true, force: true })
})

function writeConsoleLogin(orgID: string): void {
  const value = {
    type: 'oauth',
    methodID: 'device',
    access: 'fixture-console-access',
    refresh: 'fixture-console-refresh',
    expires: Date.UTC(3000, 0, 1),
    metadata: { server: 'https://opencode.ai/console', orgID }
  }
  const db = new SyncDatabase(join(root, 'opencode', 'opencode.db'))
  try {
    db.exec(CREDENTIAL_TABLE)
    db.prepare(
      `INSERT INTO credential (id, integration_id, label, value, active, time_created, time_updated)
       VALUES ('cred_console', 'opencode', 'Personal', ?, 1, 1, 1)`
    ).run(JSON.stringify(value))
  } finally {
    db.close()
  }
}

async function fetchUsage(
  options: {
    force?: boolean
    cookie?: string
    onApiKeyResolved?: (resolution: OpenCodeGoApiKeyResolution) => void
  } = {}
) {
  return fetchOpenCodeGoUsage({ environment, backend: 'v2', cookie: '', ...options })
}

it('fetches all three quota windows with a Pi key even when no OpenCode backend is detected', async () => {
  writeFileSync(
    join(root, 'auth.json'),
    '{"opencode-go":{"type":"api_key","key":"fixture-pi-key"}}'
  )
  await expect(fetchOpenCodeGoUsage({ environment, cookie: '' })).resolves.toMatchObject({
    status: 'ok',
    session: { usedPercent: 12.5 },
    weekly: { usedPercent: 40 },
    monthly: { usedPercent: 7 },
    usageMetadata: { credentialSource: 'pi-auth-file' }
  })
  expect(requests[0].get('authorization')).toBe('Bearer fixture-pi-key')
})

describe('fetchOpenCodeGoUsage with an OpenCode 2 Console sign-in', () => {
  it('reads Go usage for the signed-in org when no Go key exists', async () => {
    writeConsoleLogin('org_go')
    const result = await fetchUsage()
    expect(result).toMatchObject({
      status: 'ok',
      weekly: { usedPercent: 40 },
      usageMetadata: { credentialSource: 'opencode-console-login' }
    })
    expect(requests[0].get('authorization')).toBe('Bearer fixture-console-access')
    expect(requests[0].get('x-opencode-org-id')).toBe('org_go')
  })

  // A Zen-only sign-in must not mask a Go key that worked before sign-ins were read.
  it('keeps an auth.json Go key ahead of the sign-in', async () => {
    writeConsoleLogin('org_zen_only')
    writeFileSync(
      join(root, 'opencode', 'auth.json'),
      JSON.stringify({ 'opencode-go': { type: 'api', key: 'fixture-auth-file-key' } })
    )
    await fetchUsage()
    expect(requests[0].get('authorization')).toBe('Bearer fixture-auth-file-key')
    expect(requests[0].has('x-opencode-org-id')).toBe(false)
  })

  it('keeps OPENCODE_API_KEY ahead of the sign-in', async () => {
    writeConsoleLogin('org_zen_only')
    environment.OPENCODE_API_KEY = 'fixture-env-key'
    await fetchUsage()
    expect(requests[0].get('authorization')).toBe('Bearer fixture-env-key')
  })

  it('prefers the Pi Go key to a Console login and can use it when the DB is unreadable', async () => {
    writeConsoleLogin('org_with_pi_key')
    writeFileSync(
      join(root, 'auth.json'),
      '{"opencode-go":{"type":"api_key","key":"fixture-pi-key"}}'
    )
    await expect(fetchUsage()).resolves.toMatchObject({
      status: 'ok',
      usageMetadata: { credentialSource: 'pi-auth-file' }
    })
    expect(requests[0].has('x-opencode-org-id')).toBe(false)

    environment.OPENCODE_API_KEY = 'fixture-possibly-zen-key'
    readerWorker.crash = true
    await expect(fetchUsage()).resolves.toMatchObject({
      status: 'ok',
      usageMetadata: { credentialSource: 'pi-auth-file' }
    })
  })

  // Most OpenCode 2 users have a Zen-only sign-in; it must look exactly like no Go credential.
  it('stays hidden until its org returns Go usage, then reports errors until Go is refused', async () => {
    writeConsoleLogin('org_sequence')
    const configured: boolean[] = []
    const poll = async (status: number, body: string) => {
      nextResponse = { status, body }
      const result = await fetchUsage({
        force: true,
        onApiKeyResolved: (resolution) => configured.push(resolution.status === 'found')
      })
      return [result.status, result.usageMetadata?.failureKind]
    }
    expect(await poll(403, ENTITLEMENT_BODY)).toEqual(['unavailable', 'missing-credentials'])
    expect(await poll(500, '')).toEqual(['unavailable', 'missing-credentials'])
    expect(await poll(200, USAGE_BODY)).toEqual(['ok', undefined])
    expect(await poll(500, '')).toEqual(['error', 'server'])
    expect(await poll(401, '')).toEqual(['error', 'stale-token'])
    expect(await poll(403, ENTITLEMENT_BODY)).toEqual(['unavailable', 'missing-credentials'])
    expect(configured).toEqual([false, false, true, true, true, false])
  })

  // A session cookie also carries the Zen balance and the workspace override.
  it('keeps a configured session cookie ahead of the sign-in', async () => {
    writeConsoleLogin('org_go_with_cookie')
    expect(await fetchUsage({ cookie: 'auth=fixture-cookie' })).toMatchObject({ status: 'ok' })
    expect(requests).toHaveLength(0)
  })

  it('withholds OPENCODE_API_KEY when the credential worker crashes', async () => {
    writeConsoleLogin('org_worker_crash')
    environment.OPENCODE_API_KEY = 'fixture-env-key'
    readerWorker.crash = true
    expect(await fetchUsage()).toMatchObject({
      status: 'error',
      usageMetadata: { failureKind: 'usage-unavailable' }
    })
    expect(requests).toHaveLength(0)
  })

  it("keeps OPENCODE_API_KEY when only Orca's copy implies OpenCode 2 and the worker crashes", async () => {
    detectBackend.mockResolvedValueOnce({ backend: 'v2', managedCopy: true })
    writeConsoleLogin('org_managed_copy')
    environment.OPENCODE_API_KEY = 'fixture-env-key'
    readerWorker.crash = true
    expect(await fetchOpenCodeGoUsage({ environment, cookie: '' })).toMatchObject({ status: 'ok' })
    expect(requests[0].get('authorization')).toBe('Bearer fixture-env-key')
  })

  // A failure from an unproven org is not a Go verdict, but automated polls must not keep asking.
  it('backs off an unproven org after a server error until a user refresh', async () => {
    writeConsoleLogin('org_unproven_failure')
    nextResponse = { status: 500, body: '' }
    await fetchUsage()
    expect(await fetchUsage()).toMatchObject({ status: 'unavailable' })
    expect(requests).toHaveLength(1)
    await fetchUsage({ force: true })
    expect(requests).toHaveLength(2)
  })

  // OpenCode reads any 403 for a Console org as no Go there, not only EntitlementError bodies.
  it('stops asking a refused org on automated polls until the recheck interval or a user refresh', async () => {
    writeConsoleLogin('org_zen_recheck')
    nextResponse = { status: 403, body: '' }
    await fetchUsage()
    expect(await fetchUsage()).toMatchObject({ status: 'unavailable' })
    expect(requests).toHaveLength(1)
    await fetchUsage({ force: true })
    expect(requests).toHaveLength(2)
    vi.useFakeTimers({ now: Date.now() + 6 * 60 * 60 * 1000, toFake: ['Date'] })
    try {
      await fetchUsage()
    } finally {
      vi.useRealTimers()
    }
    expect(requests).toHaveLength(3)
  })

  it('skips cookie fallback when the keyed request is aborted while preserving entitlement fallback', async () => {
    cookieFetchSpy.mockClear()
    const controller = new AbortController()
    setMainHttpClient({
      fetch: async (_url, init) => {
        controller.abort()
        throw init?.signal?.reason ?? new DOMException('Aborted', 'AbortError')
      },
      proxySession: () => null
    })
    const aborted = await fetchOpenCodeGoUsage({
      settingsApiKey: 'sk-aborted',
      cookie: 'auth=tok; __Host-console_session=sess',
      signal: controller.signal
    })
    expect(aborted.status).toBe('unavailable')
    expect(cookieFetchSpy).not.toHaveBeenCalled()

    // Ordinary entitlement failure without abort still falls back to the cookie path.
    setMainHttpClient({
      fetch: async () => new Response(ENTITLEMENT_BODY, { status: 403 }),
      proxySession: () => null
    })
    const fallback = await fetchOpenCodeGoUsage({
      settingsApiKey: 'sk-black-only',
      cookie: 'auth=tok; __Host-console_session=sess'
    })
    expect(fallback.status).toBe('ok')
    expect(cookieFetchSpy).toHaveBeenCalledTimes(1)
  })

  it('returns cancellation when the caller aborts an entitlement fallback', async () => {
    nextResponse = { status: 403, body: ENTITLEMENT_BODY }
    const controller = new AbortController()
    cookieFetchSpy.mockImplementationOnce(async () => {
      controller.abort()
      return { provider: 'opencode-go', status: 'unavailable', error: null }
    })
    expect(
      await fetchOpenCodeGoUsage({
        settingsApiKey: 'placeholder-go-key',
        cookie: 'auth=tok; __Host-console_session=sess',
        signal: controller.signal
      })
    ).toMatchObject({ status: 'unavailable', error: 'OpenCode Go usage request cancelled' })
  })
})
