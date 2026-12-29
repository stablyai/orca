import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRateLimitServiceParts } from './rate-limit-service-parts'
import { getCodebuddyAuthDir } from '../providers/codebuddy/codebuddy-credentials'

const { codebuddyAuthDirHolder, httpFetch } = vi.hoisted(() => ({
  codebuddyAuthDirHolder: { dir: '/nonexistent-codebuddy-auth' },
  httpFetch: vi.fn()
}))

vi.mock('../../network/http-client', () => ({ getMainHttpClient: () => ({ fetch: httpFetch }) }))
vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  homedir: () => codebuddyAuthDirHolder.dir
}))
vi.mock('../../minimax/minimax-cookie-store', () => ({
  hasMiniMaxSessionCookie: async () => false
}))
vi.mock('../../minimax/minimax-api-key-store', () => ({ hasMiniMaxApiKey: async () => false }))
vi.mock('../../zcode/zcode-plan-api-key-store', () => ({ hasZcodePlanApiKey: async () => false }))
vi.mock('../../deepseek/deepseek-api-key-store', () => ({ hasDeepSeekApiKey: async () => false }))

const NOW = 1_800_000_000_000
const CREDENTIAL_FILENAME = 'Tencent-Cloud.coding-copilot.info'

const authDirs: string[] = []
afterAll(() => authDirs.forEach((dir) => rmSync(dir, { recursive: true, force: true })))

/** Writes the credential where the platform lookup looks: <home>/Library/Application Support/… */
function writeCredential(marker: string, expiresAt = Date.now() + 86_400_000): string {
  // The real platform lookup, resolved through the mocked homedir — identical on all three OSes.
  const authDir = getCodebuddyAuthDir()
  mkdirSync(authDir, { recursive: true })
  writeFileSync(
    join(authDir, CREDENTIAL_FILENAME),
    JSON.stringify({
      account: { uid: `SYNTHETIC-UID-${marker}` },
      auth: {
        accessToken: `SYNTHETIC-TOKEN-${marker}`,
        domain: 'www.codebuddy.cn',
        expiresAt
      }
    })
  )
  return authDir
}

function okResponse(balance: number): Response {
  return new Response(
    JSON.stringify({
      code: 0,
      data: {
        Packages: [{ CycleTotalCapacity: '10', CycleRemainCapacity: String(balance) }],
        TotalCredits: String(balance)
      }
    }),
    { status: 200 }
  )
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  httpFetch.mockReset()
  const authDir = mkdtempSync(join(tmpdir(), 'codebuddy-lane-'))
  authDirs.push(authDir)
  codebuddyAuthDirHolder.dir = authDir
  // Pin the platform roots the real getCodebuddyAuthDir consults, so all three OSes resolve
  // inside the isolated home instead of the machine's real data directories.
  vi.stubEnv('XDG_DATA_HOME', join(authDir, 'xdg-data'))
  vi.stubEnv('LOCALAPPDATA', join(authDir, 'appdata-local'))
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

function createService() {
  const parts = createRateLimitServiceParts({ networkProxySettings: () => undefined })
  parts.gate.setProviderUsagePolicyResolver((p) => (p === 'codebuddy' ? 'enabled' : 'disabled'))
  return parts
}

function holdMeterRequest() {
  const started = Promise.withResolvers<void>()
  const response = Promise.withResolvers<Response>()
  httpFetch.mockImplementationOnce(() => {
    started.resolve()
    return response.promise
  })
  return { started: started.promise, respond: response.resolve }
}

describe('codebuddy lane rejection lock', () => {
  it('retains credits for a lapsed login but never shows them for a different account', async () => {
    const service = createService()
    try {
      writeCredential('ONE')
      httpFetch.mockResolvedValueOnce(okResponse(7))
      await service.codebuddy.fetch()
      vi.setSystemTime(NOW + 60 * 60 * 1000)
      writeCredential('ONE', NOW)
      await service.codebuddy.fetch('watch')
      expect(service.readings.current.codebuddy).toMatchObject({
        status: 'error',
        updatedAt: NOW,
        extraUsage: { unit: 'credits', balance: 7 },
        usageMetadata: { failureKind: 'delegated-refresh-required' }
      })

      writeCredential('TWO', NOW)
      await service.codebuddy.fetch('watch')
      expect(service.readings.current.codebuddy?.extraUsage).toBeUndefined()
    } finally {
      service.lifecycle.stop()
    }
  })

  it.each([200, 401])(
    'discards a %i response for a replaced login and reads the new account',
    async (status) => {
      writeCredential('ONE')
      const meter = holdMeterRequest()
      const service = createService()
      try {
        const inflight = service.codebuddy.fetch()
        await meter.started
        writeCredential('TWO')
        httpFetch.mockResolvedValueOnce(okResponse(7))
        meter.respond(status === 200 ? okResponse(99) : new Response('denied', { status }))
        await inflight
        expect(service.readings.current.codebuddy).toMatchObject({
          status: 'ok',
          extraUsage: { unit: 'credits', balance: 7 }
        })
      } finally {
        service.lifecycle.stop()
      }
    }
  )

  it('replaces a healthy balance when the CLI login changes while enabled', async () => {
    writeCredential('ONE')
    httpFetch.mockResolvedValueOnce(okResponse(7))
    const service = createService()
    try {
      await service.codebuddy.fetch()
      expect(service.readings.current.codebuddy).toMatchObject({
        status: 'ok',
        extraUsage: { unit: 'credits', balance: 7 }
      })

      // The watcher keeps tracking a healthy CodeBuddy balance so a login switch cannot
      // leave the previous account's credits in the active slot.
      writeCredential('TWO')
      httpFetch.mockResolvedValueOnce(okResponse(9))
      await service.polling.refreshDue()
      await vi.waitFor(() =>
        expect(service.readings.current.codebuddy).toMatchObject({
          status: 'ok',
          extraUsage: { balance: 9 }
        })
      )
    } finally {
      service.lifecycle.stop()
    }
  })

  it('settles the emptied slot after a re-enable while the login stays rejected', async () => {
    writeCredential('ONE')
    const service = createService()
    try {
      httpFetch.mockResolvedValueOnce(okResponse(7))
      await service.codebuddy.fetch()
      vi.setSystemTime(NOW + 6 * 60 * 1000)
      httpFetch.mockResolvedValueOnce(new Response('denied', { status: 401 }))
      await service.codebuddy.fetch()
      expect(service.readings.current.codebuddy).toMatchObject({
        status: 'error',
        updatedAt: NOW,
        extraUsage: { unit: 'credits', balance: 7 },
        usageMetadata: { failureKind: 'stale-token' }
      })

      // Disabling and re-enabling empties the slot; the resume read must settle the
      // rejection again without spending the login or restoring the cached credits.
      service.gate.setProviderUsagePolicyResolver(() => 'disabled')
      service.enablement.reconcile()
      expect(service.readings.current.codebuddy?.status).toBe('unavailable')
      service.gate.viewers = 1
      service.gate.setProviderUsagePolicyResolver((p) =>
        p === 'codebuddy' ? 'enabled' : 'disabled'
      )
      service.enablement.reconcile()
      await vi.waitFor(() => {
        const reading = service.readings.current.codebuddy
        expect(reading?.status).toBe('error')
        expect(reading?.usageMetadata?.failureKind).toBe('stale-token')
        expect(reading?.extraUsage).toBeUndefined()
        expect(reading?.session).toBeNull()
        expect(reading?.weekly).toBeNull()
      })
      expect(httpFetch).toHaveBeenCalledTimes(2)

      // Later automatic reads keep the settled rejection instead of republishing it.
      const settled = service.readings.current.codebuddy
      vi.setSystemTime(NOW + 12 * 60 * 1000)
      await service.codebuddy.fetch()
      expect(service.readings.current.codebuddy).toBe(settled)
      expect(httpFetch).toHaveBeenCalledTimes(2)
    } finally {
      service.lifecycle.stop()
    }
  })

  it('schedules a recovery read when the bounded retry also observes a login change', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    writeCredential('ONE')
    const first = holdMeterRequest()
    const second = holdMeterRequest()
    const service = createService()
    try {
      const inflight = service.codebuddy.fetch()
      await first.started
      writeCredential('TWO')
      first.respond(okResponse(99))
      // The bounded retry reads login TWO, which also changes mid-flight.
      await second.started
      writeCredential('THREE')
      second.respond(okResponse(88))
      await inflight
      // Both rounds were discarded, the immediate retry bound is exhausted, and no
      // recovery has run yet: the slot stays empty.
      expect(service.readings.current.codebuddy).toBeNull()
      expect(httpFetch).toHaveBeenCalledTimes(2)

      httpFetch.mockImplementationOnce(async () => okResponse(11))
      await vi.advanceTimersByTimeAsync(6_000)
      // The recovery read settles through real fs awaits and a dynamic module import; turn
      // the event loop until the meter call lands and the reading settles.
      for (let i = 0; i < 1_000 && httpFetch.mock.calls.length < 3; i += 1) {
        await new Promise((resolve) => setImmediate(resolve))
      }
      for (let i = 0; i < 1_000 && service.readings.current.codebuddy?.status !== 'ok'; i += 1) {
        await new Promise((resolve) => setImmediate(resolve))
      }
      expect(httpFetch).toHaveBeenCalledTimes(3)
      expect(service.readings.current.codebuddy).toMatchObject({
        status: 'ok',
        extraUsage: { unit: 'credits', balance: 11 }
      })
    } finally {
      service.lifecycle.stop()
    }
  })

  it('does not unlock when an unrelated credential file appears in the same directory', async () => {
    const dir = writeCredential('ONE')
    httpFetch.mockResolvedValueOnce(new Response('denied', { status: 401 }))

    const service = createService()
    try {
      await service.codebuddy.fetch()
      expect(service.readings.current.codebuddy?.usageMetadata?.failureKind).toBe('stale-token')

      // A sibling account file changes the directory but not the rejected credential itself.
      writeFileSync(join(dir, 'another-provider.info'), 'unrelated')
      vi.setSystemTime(NOW + 6 * 60 * 1000)
      await service.codebuddy.fetch()
      expect(service.readings.current.codebuddy?.usageMetadata?.failureKind).toBe('stale-token')

      // Only rewriting the real credential file unlocks automatic reads.
      writeCredential('TWO')
      vi.setSystemTime(NOW + 12 * 60 * 1000)
      httpFetch.mockImplementationOnce(async () => okResponse(9))
      await service.polling.refreshDue()
      await vi.waitFor(() => {
        const reading = service.readings.current.codebuddy
        expect(reading?.status).toBe('ok')
      })
    } finally {
      service.lifecycle.stop()
    }
  })
})

describe('codebuddy lane queued round authorization', () => {
  it('does not execute or publish an unauthorized round queued behind an authorized one', async () => {
    writeCredential('ONE')
    const meter = holdMeterRequest()

    const service = createService()
    try {
      // The user's manual refresh is the authorized round in flight.
      const authorized = service.codebuddy.fetch('user')
      await meter.started

      // A watcher-style dispatch queues an unauthorized round behind it.
      const unauthorized = service.codebuddy.fetch('watch')

      service.gate.setProviderUsagePolicyResolver(() => 'disabled')
      service.enablement.reconcile()
      meter.respond(new Response('denied', { status: 401 }))
      await authorized
      await unauthorized

      // The disable transition aborts and discards the in-flight round, and the queued round
      // is refused: neither may publish over the disabled snapshot.
      const reading = service.readings.current.codebuddy
      expect(reading?.status).toBe('unavailable')
      expect(reading?.usageMetadata?.failureKind).toBeUndefined()
      expect(httpFetch).toHaveBeenCalledTimes(1)
    } finally {
      service.lifecycle.stop()
    }
  })

  it('restarts the lane when re-enabled before an aborted meter finishes', async () => {
    writeCredential('ONE')
    const meter = holdMeterRequest()
    const service = createService()
    try {
      service.gate.viewers = 1
      const inflight = service.codebuddy.fetch()
      await meter.started
      service.gate.setProviderUsagePolicyResolver(() => 'disabled')
      service.enablement.reconcile()
      service.queue.isFetching = true
      service.gate.setProviderUsagePolicyResolver((p) =>
        p === 'codebuddy' ? 'enabled' : 'disabled'
      )
      service.enablement.reconcile()
      httpFetch.mockResolvedValueOnce(okResponse(12))
      meter.respond(okResponse(42))
      await inflight
      await vi.waitFor(() =>
        expect(service.readings.current.codebuddy).toMatchObject({
          status: 'ok',
          extraUsage: { balance: 12 }
        })
      )
    } finally {
      service.lifecycle.stop()
    }
  })

  it('executes and records an authorized round queued behind a watcher round', async () => {
    writeCredential('ONE')
    const meter = holdMeterRequest()

    const service = createService()
    try {
      // The watcher round is unauthorized and in flight.
      const watcher = service.codebuddy.fetch('watch')
      await meter.started

      // The user's manual refresh queues with its own authorization.
      const authorized = service.codebuddy.fetch('user')

      meter.respond(new Response('denied', { status: 401 }))

      // The lane loop runs both rounds sequentially: the watcher round records the stale-token
      // rejection, and the authorized round keeps its own authorization and publishes the balance.
      httpFetch.mockImplementationOnce(async () => okResponse(42))
      await Promise.all([watcher, authorized])
      const reading = service.readings.current.codebuddy
      expect(reading?.status).toBe('ok')
      expect(
        reading?.extraUsage && reading.extraUsage.unit === 'credits'
          ? reading.extraUsage.balance
          : null
      ).toBe(42)
    } finally {
      service.lifecycle.stop()
    }
  })
})

describe('codebuddy reads while disabled', () => {
  it('makes no meter request for an explicit refresh while the provider is disabled', async () => {
    writeCredential('ONE')

    const service = createService()
    try {
      service.gate.setProviderUsagePolicyResolver(() => 'disabled')
      service.enablement.reconcile()
      httpFetch.mockImplementationOnce(async () => okResponse(42))

      // The host's disable decision outranks even a named paired-client refresh.
      await service.codebuddy.fetch('user')

      expect(httpFetch).not.toHaveBeenCalled()
      expect(service.readings.current.codebuddy?.status).toBe('unavailable')
    } finally {
      service.lifecycle.stop()
    }
  })

  it('does not restore a suspended balance from a login that changed while disabled', async () => {
    writeCredential('ONE')
    httpFetch.mockResolvedValueOnce(okResponse(7))
    const service = createService()
    try {
      service.gate.viewers = 1
      await service.codebuddy.fetch()
      service.gate.setProviderUsagePolicyResolver(() => 'disabled')
      service.enablement.reconcile()
      writeCredential('TWO')
      httpFetch.mockResolvedValueOnce(okResponse(9))
      service.gate.setProviderUsagePolicyResolver((p) =>
        p === 'codebuddy' ? 'enabled' : 'disabled'
      )
      service.enablement.reconcile()

      // The slot must not republish account ONE's balance after the re-enable.
      const reading = service.readings.current.codebuddy
      expect(
        reading?.extraUsage && reading.extraUsage.unit === 'credits'
          ? reading.extraUsage.balance
          : null
      ).not.toBe(7)
      await vi.waitFor(() =>
        expect(service.readings.current.codebuddy).toMatchObject({
          status: 'ok',
          extraUsage: { unit: 'credits', balance: 9 }
        })
      )
    } finally {
      service.lifecycle.stop()
    }
  })
})

describe('codebuddy lane stop handling', () => {
  it('releases queued forced refreshes on stop and publishes nothing from the aborted read', async () => {
    writeCredential('ONE')
    const meter = holdMeterRequest()

    const service = createService()
    try {
      const inflight = service.codebuddy.fetch()
      await meter.started

      const forced = service.codebuddy.fetch('user')
      let forcedSettled = false
      void forced.then(() => {
        forcedSettled = true
      })
      expect(forcedSettled).toBe(false)

      // Stop resolves the queued waiter independently: the original HTTP promise is still
      // pending here, so the waiter's release cannot have been caused by the read ending.
      service.lifecycle.stop()
      await forced
      expect(forcedSettled).toBe(true)
      expect(service.readings.current.codebuddy?.usageMetadata?.failureKind).not.toBe('stale-token')

      // Only now end the original request; the post-stop guard must keep the state untouched.
      meter.respond(new Response('denied', { status: 401 }))
      await inflight
      expect(service.readings.current.codebuddy?.usageMetadata?.failureKind).not.toBe('stale-token')

      // Post-stop calls are refused outright: no further meter requests, no hang.
      const stopped = service.readings.current.codebuddy
      await service.codebuddy.fetch('user')
      expect(service.readings.current.codebuddy).toBe(stopped)
    } finally {
      service.lifecycle.stop()
    }
  })
})

describe('codebuddy in shared refresh plans', () => {
  it('keeps a due CodeBuddy refetch off the shared full plan', async () => {
    writeCredential('ONE')
    const service = createService()
    try {
      httpFetch.mockResolvedValueOnce(okResponse(7))
      await service.codebuddy.fetch()
      vi.setSystemTime(NOW + 6 * 60 * 1000)
      expect(service.plan.next(Date.now())).toEqual({
        kind: 'providers',
        providers: ['codebuddy']
      })
    } finally {
      service.lifecycle.stop()
    }
  })

  it('dispatches a due CodeBuddy read despite a recent shared-queue failure', async () => {
    writeCredential('ONE')
    const service = createService()
    try {
      httpFetch.mockResolvedValueOnce(okResponse(7))
      await service.codebuddy.fetch()
      vi.setSystemTime(NOW + 6 * 60 * 1000)
      // The shared queue just threw; its cooldown must not delay CodeBuddy's independent lane.
      service.queue.threwAt = Date.now()
      httpFetch.mockResolvedValueOnce(okResponse(9))
      await service.polling.refreshDue()
      await vi.waitFor(() =>
        expect(service.readings.current.codebuddy).toMatchObject({
          status: 'ok',
          extraUsage: { unit: 'credits', balance: 9 }
        })
      )
    } finally {
      service.lifecycle.stop()
    }
  })

  it('dispatches a due CodeBuddy read before cooldown for a full plan too', async () => {
    writeCredential('ONE')
    const service = createService()
    try {
      httpFetch.mockResolvedValueOnce(okResponse(7))
      await service.codebuddy.fetch()
      vi.setSystemTime(NOW + 6 * 60 * 1000)
      // A stale healthy Grok reading turns the plan into a shared full cycle.
      service.gate.setProviderUsagePolicyResolver((p) =>
        p === 'codebuddy' || p === 'grok' ? 'enabled' : 'disabled'
      )
      service.readings.set('grok', {
        provider: 'grok',
        session: null,
        weekly: null,
        updatedAt: NOW,
        error: null,
        status: 'ok'
      })
      // The shared queue just threw; its cooldown holds the full cycle but not CodeBuddy's lane.
      service.queue.threwAt = Date.now()
      expect(service.plan.next(Date.now())).toEqual({ kind: 'full' })
      httpFetch.mockResolvedValueOnce(okResponse(9))
      await service.polling.refreshDue()
      await vi.waitFor(() =>
        expect(service.readings.current.codebuddy).toMatchObject({
          status: 'ok',
          extraUsage: { unit: 'credits', balance: 9 }
        })
      )
      // The cooldown kept the shared full cycle down; only the CodeBuddy lane spent a request.
      expect(httpFetch).toHaveBeenCalledTimes(2)
    } finally {
      service.lifecycle.stop()
    }
  })

  it('keeps a broad paired refresh from unlocking a rejected login', async () => {
    writeCredential('ONE')
    httpFetch.mockResolvedValueOnce(new Response('denied', { status: 401 }))
    const service = createService()
    try {
      await service.codebuddy.fetch()
      expect(service.readings.current.codebuddy?.usageMetadata?.failureKind).toBe('stale-token')

      // A paired client refreshing Claude/Codex rows never names CodeBuddy, so its broad
      // refresh must not spend the rejected login; the named desktop refresh still can.
      httpFetch.mockClear()
      await service.polling.fetchAll({ force: true, explicit: true, codebuddyExplicit: false })
      expect(httpFetch).not.toHaveBeenCalled()
      expect(service.readings.current.codebuddy?.usageMetadata?.failureKind).toBe('stale-token')
    } finally {
      service.lifecycle.stop()
    }
  })

  it('lets an explicit shared refresh retry a rejected login', async () => {
    writeCredential('ONE')
    httpFetch.mockResolvedValueOnce(new Response('denied', { status: 401 }))
    const service = createService()
    try {
      await service.codebuddy.fetch()
      expect(service.readings.current.codebuddy?.usageMetadata?.failureKind).toBe('stale-token')

      // The shared refresh-all path must stay able to unlock the rejected credential digest.
      httpFetch.mockResolvedValueOnce(okResponse(42))
      await service.polling.fetchAll({ force: true, explicit: true })
      await vi.waitFor(() =>
        expect(service.readings.current.codebuddy).toMatchObject({
          status: 'ok',
          extraUsage: { unit: 'credits', balance: 42 }
        })
      )
    } finally {
      service.lifecycle.stop()
    }
  })

  it('starts due credential refreshes without waiting for the CodeBuddy meter', async () => {
    writeCredential('ONE')
    httpFetch.mockResolvedValueOnce(new Response('denied', { status: 401 }))
    const service = createService()
    try {
      await service.codebuddy.fetch()
      expect(service.readings.current.codebuddy?.usageMetadata?.failureKind).toBe('stale-token')

      // A rewritten credential makes CodeBuddy due; its held meter must not block the dispatch loop.
      const meter = holdMeterRequest()
      writeCredential('TWO')
      const due = service.polling.refreshDue()
      await meter.started
      await due
      expect(httpFetch).toHaveBeenCalledTimes(2)
      meter.respond(okResponse(9))
      await vi.waitFor(() =>
        expect(service.readings.current.codebuddy).toMatchObject({
          status: 'ok',
          extraUsage: { balance: 9 }
        })
      )
    } finally {
      service.lifecycle.stop()
    }
  })
})
