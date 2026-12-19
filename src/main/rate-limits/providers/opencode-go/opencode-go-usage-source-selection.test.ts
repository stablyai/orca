import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setMainHttpClient } from '../../../network/http-client'
import SyncDatabase from '../../../sqlite/sync-database'
import { readCodexBackendFile } from '../codex/codex-backend-auth'
import type { OpenCodeGoApiKeyResolution } from './opencode-go-api-key-source'
import { fetchOpenCodeGoUsage } from './opencode-go-usage-source-selection'
import type * as BoundedFileReader from '../../../../shared/file-content/node-bounded-file-reader'

const readerWorker = vi.hoisted(() => ({ crash: false }))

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

vi.mock('./opencode-go-request-session', () => ({
  OPENCODE_BASE_URL: 'https://opencode.ai',
  createOpenCodeRequestSession: async () => ({
    fetch: (...args: Parameters<typeof fetch>) => cookieFetch(...args)
  }),
  clearOpenCodeSessionCookies: async () => {}
}))

vi.mock('../../../../shared/file-content/node-bounded-file-reader', async (importOriginal) => {
  const actual = await importOriginal<typeof BoundedFileReader>()
  return {
    ...actual,
    async readNodeFileWithinLimit(...args: Parameters<typeof actual.readNodeFileWithinLimit>) {
      const [path, limit, options] = args
      if (piAuthFixturePaths.has(path)) {
        const fixturePath = join(root, 'auth.json')
        await pausePiRead?.(path)
        return actual.readNodeFileWithinLimit(fixturePath, limit, options)
      }
      return actual.readNodeFileWithinLimit(...args)
    }
  }
})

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
let unscopedResponse: typeof nextResponse | undefined
let cookieFetch: typeof fetch
let piAuthFixturePaths: Set<string>
let pausePiRead: ((path: string) => Promise<void>) | undefined

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-opencode-go-console-')))
  piAuthFixturePaths = new Set([join(root, 'auth.json')])
  environment = { XDG_DATA_HOME: root, PI_CODING_AGENT_DIR: root }
  mkdirSync(join(root, 'opencode'))
  requests = []
  readerWorker.crash = false
  nextResponse = { status: 200, body: USAGE_BODY }
  unscopedResponse = undefined
  pausePiRead = undefined
  cookieFetch = async (url) => {
    const pathname = new URL(String(url)).pathname
    if (pathname === '/_server') {
      return new Response('{id:"org_cookie"}')
    }
    if (pathname === '/console/api/billing/status') {
      return Response.json({
        mode: 'pay-as-you-go',
        billingMode: 'prepaid',
        balanceMicroCents: '725000000'
      })
    }
    const meter = { usedMicroCents: 62, limitMicroCents: 100 }
    return Response.json({ access: { meters: { fiveHour: meter, week: meter } } })
  }
  setMainHttpClient({
    fetch: async (_url, init) => {
      const headers = new Headers(init?.headers)
      requests.push(headers)
      const response = (!headers.has('x-opencode-org-id') && unscopedResponse) || nextResponse
      return new Response(response.body, {
        status: response.status,
        headers: { 'Content-Type': 'application/json' }
      })
    },
    proxySession: () => null
  })
})

afterEach(() => {
  vi.useRealTimers()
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

function writePiKey(): void {
  writeFileSync(
    join(root, 'auth.json'),
    '{"opencode-go":{"type":"api_key","key":"fixture-pi-key"}}'
  )
}

function stallPiRead(...directories: string[]) {
  for (const directory of directories) {
    piAuthFixturePaths.add(join(directory, 'auth.json'))
  }
  const pathsRead: string[] = []
  const started = Promise.withResolvers<void>()
  const blocked = Promise.withResolvers<void>()
  pausePiRead = (path) => {
    pathsRead.push(path)
    started.resolve()
    return blocked.promise
  }
  return { started: started.promise, release: blocked.resolve, pathsRead }
}

function fetchPiUsage(piDir: string) {
  return fetchOpenCodeGoUsage({
    environment: { ...environment, PI_CODING_AGENT_DIR: piDir },
    backend: 'v1',
    cookie: ''
  })
}

async function fetchUsage(
  options: {
    force?: boolean
    cookie?: string
    workspaceIdOverride?: string
    signal?: AbortSignal
    onApiKeyResolved?: (resolution: OpenCodeGoApiKeyResolution) => void
  } = {}
) {
  return fetchOpenCodeGoUsage({ environment, backend: 'v2', cookie: '', ...options })
}

it('fetches all three quota windows with a Pi key even when no OpenCode backend is detected', async () => {
  writePiKey()
  await expect(fetchOpenCodeGoUsage({ environment, cookie: '' })).resolves.toMatchObject({
    status: 'ok',
    session: { usedPercent: 12.5 },
    weekly: { usedPercent: 40 },
    monthly: { usedPercent: 7 },
    usageMetadata: { credentialSource: 'pi-auth-file' }
  })
  expect(requests[0].get('authorization')).toBe('Bearer fixture-pi-key')
})

it.each([
  ['a local path', '', ''],
  [
    'ordinary and extended WSL aliases',
    String.raw`\\wsl.localhost\Ubuntu\home\pi\agent`,
    String.raw`\\?\UNC\wsl$\ubuntu\home\pi\agent`
  ],
  [
    'the extended localhost spelling',
    String.raw`\\?\UNC\wsl.localhost\Ubuntu\home\pi\agent`,
    String.raw`\\wsl$\ubuntu\home\pi\agent`
  ],
  [
    'the UNC device namespace',
    String.raw`\\.\unc\wsl.localhost\Ubuntu\home\pi\agent`,
    String.raw`\\wsl.localhost\ubuntu\home\pi\agent`
  ]
])('keeps the shared Pi read usable after a caller times out with %s', async (_case, a, b) => {
  writePiKey()
  const firstDir = a || root
  const secondDir = b || root
  const stalled = stallPiRead(firstDir, secondDir)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const first = fetchPiUsage(firstDir)
    await stalled.started
    await vi.runOnlyPendingTimersAsync()
    await expect(first).resolves.toMatchObject({
      status: 'unavailable',
      usageMetadata: { failureKind: 'missing-credentials' }
    })

    const second = fetchPiUsage(secondDir)
    stalled.release()
    await expect(second).resolves.toMatchObject({
      status: 'ok',
      weekly: { usedPercent: 40 },
      usageMetadata: { credentialSource: 'pi-auth-file' }
    })
    expect(stalled.pathsRead).toEqual([join(firstDir, 'auth.json')])
  } finally {
    stalled.release()
  }
})

it('limits stalled WSL Pi reads without delaying Codex auth in the same distro', async () => {
  writePiKey()
  const firstDir = String.raw`\\wsl.localhost\Ubuntu\home\one\.pi\agent`
  const secondDir = String.raw`\\?\UNC\wsl$\ubuntu\home\two\.pi\agent`
  const stalled = stallPiRead(firstDir, secondDir)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const first = fetchPiUsage(firstDir)
    await stalled.started
    await vi.runOnlyPendingTimersAsync()
    await expect(first).resolves.toMatchObject({ status: 'unavailable' })

    const second = fetchPiUsage(secondDir)
    const controller = new AbortController()
    const codexDeadline = setTimeout(() => controller.abort(), 500)
    const codex = readCodexBackendFile(
      String.raw`\\wsl$\Ubuntu\home\me\.codex\auth.json`,
      controller.signal,
      async () => '{}'
    ).catch(() => null)
    try {
      await vi.runOnlyPendingTimersAsync()
      await expect(codex).resolves.toBe('{}')
      await expect(second).resolves.toMatchObject({ status: 'unavailable' })
      const resumed = fetchPiUsage(firstDir)
      stalled.release()
      await expect(resumed).resolves.toMatchObject({
        status: 'ok',
        usageMetadata: { credentialSource: 'pi-auth-file' }
      })
      expect(stalled.pathsRead).toEqual([join(firstDir, 'auth.json')])
    } finally {
      clearTimeout(codexDeadline)
    }
  } finally {
    stalled.release()
  }
})

it('keeps Go usage on the explicitly selected cookie workspace when Pi has a Go key', async () => {
  writePiKey()
  const fetchWorkspace = cookieFetch
  cookieFetch = async (url, init) =>
    new Headers(init?.headers).get('x-org-id') === 'org_selected'
      ? fetchWorkspace(url, init)
      : new Response(null, { status: 404 })

  await expect(
    fetchUsage({
      cookie: 'auth=fixture-cookie',
      workspaceIdOverride: 'org_selected'
    })
  ).resolves.toMatchObject({
    status: 'ok',
    session: { usedPercent: 62 },
    weekly: { usedPercent: 62 },
    extraUsage: { balance: 7.25, currencyCode: 'USD' }
  })
})

it('keeps Zen balance alongside Go usage when a cookie discovers its workspace and Pi has a Go key', async () => {
  writePiKey()
  await expect(fetchUsage({ cookie: 'auth=fixture-cookie' })).resolves.toMatchObject({
    status: 'ok',
    weekly: { usedPercent: 62 },
    extraUsage: { balance: 7.25, currencyCode: 'USD' }
  })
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
    writePiKey()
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

  it.each([
    ['credential rejection', 401, ''],
    ['Go entitlement denial', 403, ENTITLEMENT_BODY],
    ['server failure', 500, '']
  ])('uses the existing Console login after a Pi %s', async (_reason, status, body) => {
    writeConsoleLogin('org_console_fallback')
    writePiKey()
    unscopedResponse = { status, body }

    await expect(fetchUsage()).resolves.toMatchObject({
      status: 'ok',
      weekly: { usedPercent: 40 },
      usageMetadata: { credentialSource: 'opencode-console-login' }
    })
  })

  it('reads Console quota after an unresponsive Pi auth file reaches its read deadline', async () => {
    writeConsoleLogin('org_read_deadline')
    writePiKey()
    const stalled = stallPiRead()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const reading = fetchUsage()
      await stalled.started
      await vi.runOnlyPendingTimersAsync()
      await expect(reading).resolves.toMatchObject({
        status: 'ok',
        weekly: { usedPercent: 40 },
        usageMetadata: { credentialSource: 'opencode-console-login' }
      })
    } finally {
      stalled.release()
    }
  })

  it('returns cancellation while a Pi auth read is still stalled', async () => {
    writeConsoleLogin('org_read_cancel')
    writePiKey()
    const stalled = stallPiRead()
    const controller = new AbortController()
    try {
      const reading = fetchUsage({ signal: controller.signal })
      await stalled.started
      controller.abort()
      await expect(reading).resolves.toMatchObject({
        status: 'unavailable',
        error: 'OpenCode Go usage request cancelled'
      })
    } finally {
      stalled.release()
    }
  })

  it('retries the first Console transport error after Pi fails in transport', async () => {
    writeConsoleLogin('org_transport_retry')
    writePiKey()
    const firstConsoleAttempt = Promise.withResolvers<void>()
    let consoleAttempted = false
    setMainHttpClient({
      fetch: async (_url, init) => {
        if (!new Headers(init?.headers).has('x-opencode-org-id')) {
          throw new Error('net::ERR_INTERNET_DISCONNECTED')
        }
        if (!consoleAttempted) {
          consoleAttempted = true
          firstConsoleAttempt.resolve()
          throw new Error('net::ERR_CONNECTION_RESET')
        }
        return new Response(USAGE_BODY)
      },
      proxySession: () => null
    })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const reading = fetchUsage()
    await firstConsoleAttempt.promise
    await vi.advanceTimersByTimeAsync(1_000)
    await expect(reading).resolves.toMatchObject({
      status: 'ok',
      weekly: { usedPercent: 40 },
      usageMetadata: { credentialSource: 'opencode-console-login' }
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

    // Ordinary entitlement failure without abort still falls back to the cookie path.
    setMainHttpClient({
      fetch: async () => new Response(ENTITLEMENT_BODY, { status: 403 }),
      proxySession: () => null
    })
    const fallback = await fetchOpenCodeGoUsage({
      settingsApiKey: 'sk-black-only',
      cookie: 'auth=tok; __Host-console_session=sess'
    })
    expect(fallback).toMatchObject({ status: 'ok', weekly: { usedPercent: 62 } })
  })

  it('returns cancellation when the caller aborts an entitlement fallback', async () => {
    nextResponse = { status: 403, body: ENTITLEMENT_BODY }
    const controller = new AbortController()
    cookieFetch = async () => {
      controller.abort()
      return new Response(null, { status: 500 })
    }
    expect(
      await fetchOpenCodeGoUsage({
        settingsApiKey: 'placeholder-go-key',
        cookie: 'auth=tok; __Host-console_session=sess',
        signal: controller.signal
      })
    ).toMatchObject({ status: 'unavailable', error: 'OpenCode Go usage request cancelled' })
  })
})
