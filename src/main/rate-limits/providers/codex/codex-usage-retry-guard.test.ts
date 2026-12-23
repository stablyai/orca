import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { classifyCodexProbeContact, type CodexProbeContact } from './codex-rpc-failure-kind'
import { withCodexUsageRetry } from './codex-usage-refresh-retry'
import {
  codexProbeKey,
  heldCodexProbeReplay,
  runGuardedCodexProbe,
  sendGuardedCodexGet
} from './codex-usage-retry-guard'

const USAGE_URL = 'https://chatgpt.com/backend-api/wham/usage'
const CREDITS_URL = 'https://chatgpt.com/backend-api/wham/rate-limit-reset-credits'
let nextBearer = 0
const homes: string[] = []
afterAll(() => homes.forEach((home) => rmSync(home, { recursive: true, force: true })))

function newHome(auth: object): string {
  const home = mkdtempSync(join(tmpdir(), 'codex-retry-guard-'))
  homes.push(home)
  writeFileSync(join(home, 'auth.json'), JSON.stringify(auth))
  return home
}

function bearerInit(): RequestInit {
  return { headers: { Authorization: `Bearer token-${++nextBearer}` } }
}

function backend(status: number) {
  return vi.fn(async () => new Response(null, { status }))
}

function failure(updatedAt: number): ProviderRateLimits {
  return {
    provider: 'codex',
    session: null,
    weekly: null,
    updatedAt,
    error: 'Your access token could not be refreshed. Please sign in again.',
    status: 'error'
  }
}

describe('direct usage GETs', () => {
  it('stops sending a bearer after three 401s and counts each endpoint separately', async () => {
    const init = bearerInit()
    const refused = backend(401)
    for (let i = 0; i < 4; i++) {
      expect((await sendGuardedCodexGet(USAGE_URL, init, undefined, refused)).status).toBe(401)
    }
    expect(refused).toHaveBeenCalledTimes(3)

    const credits = backend(200)
    await sendGuardedCodexGet(CREDITS_URL, init, undefined, credits)
    expect(credits).toHaveBeenCalledTimes(1)
  })

  it('holds a bearer after three 403s and replays the 403', async () => {
    const init = bearerInit()
    const blocked = backend(403)
    for (let i = 0; i < 4; i++) {
      expect((await sendGuardedCodexGet(USAGE_URL, init, undefined, blocked)).status).toBe(403)
    }
    expect(blocked).toHaveBeenCalledTimes(3)
  })

  it('never counts network errors, 429 or 5xx, and a success clears earlier 401s', async () => {
    const init = bearerInit()
    for (const status of [500, 429, 503, 500]) {
      await sendGuardedCodexGet(USAGE_URL, init, undefined, backend(status))
    }
    const offline = vi.fn(async (): Promise<Response> => {
      throw new TypeError('fetch failed')
    })
    await expect(sendGuardedCodexGet(USAGE_URL, init, undefined, offline)).rejects.toThrow()
    await sendGuardedCodexGet(USAGE_URL, init, undefined, backend(401))
    await sendGuardedCodexGet(USAGE_URL, init, undefined, backend(401))
    await sendGuardedCodexGet(USAGE_URL, init, undefined, backend(200))

    const refused = backend(401)
    for (let i = 0; i < 4; i++) {
      await sendGuardedCodexGet(USAGE_URL, init, undefined, refused)
    }
    expect(refused).toHaveBeenCalledTimes(3)
  })

  it('reserves before sending so concurrent checks cannot pass three refusals', async () => {
    const init = bearerInit()
    const gate = Promise.withResolvers<void>()
    const refused = vi.fn(async () => {
      await gate.promise
      return new Response(null, { status: 401 })
    })
    const checks = Array.from({ length: 5 }, () =>
      sendGuardedCodexGet(USAGE_URL, init, undefined, refused).catch(() => null)
    )
    gate.resolve()
    await Promise.all(checks)
    expect(refused).toHaveBeenCalledTimes(3)
  })

  it('lets one Refresh send once more per home, and only while that Refresh runs', async () => {
    const init = bearerInit()
    const options = { codexHomePath: '/tmp/refresh-home' }
    const refused = backend(401)
    for (let i = 0; i < 3; i++) {
      await sendGuardedCodexGet(USAGE_URL, init, options, refused)
    }
    await withCodexUsageRetry(async () => {
      await sendGuardedCodexGet(USAGE_URL, init, options, refused)
      await sendGuardedCodexGet(USAGE_URL, init, options, refused)
    })
    await sendGuardedCodexGet(USAGE_URL, init, options, refused)
    expect(refused).toHaveBeenCalledTimes(4)

    // Overlapping Refreshes share one try per home, and one ending does not revoke the other's.
    await withCodexUsageRetry(async () => {
      await withCodexUsageRetry(async () => {})
      await sendGuardedCodexGet(USAGE_URL, init, options, refused)
      expect(refused).toHaveBeenCalledTimes(5)
      await withCodexUsageRetry(() => sendGuardedCodexGet(USAGE_URL, init, options, refused))
    })
    expect(refused).toHaveBeenCalledTimes(5)

    // The WSL-first read leaves the Refresh to the renewal-capable probe.
    await withCodexUsageRetry(() =>
      sendGuardedCodexGet(USAGE_URL, init, { ...options, withoutRefreshRetry: true }, refused)
    )
    expect(refused).toHaveBeenCalledTimes(5)
  })
})

describe('app-server probes', () => {
  async function probeWith(key: string, contact: CodexProbeContact, at = 0) {
    const probe = vi.fn(async (onContact: (contact: CodexProbeContact) => void) => {
      onContact(contact)
      return failure(at)
    })
    const result = await runGuardedCodexProbe(key, undefined, probe)
    return { probe, result }
  }

  it('holds a login after three probes that may have reached the provider and replays the last one', async () => {
    const key = `home-a\n${++nextBearer}`
    await probeWith(key, 'unknown', 1)
    await probeWith(key, 'unknown', 2)
    expect(heldCodexProbeReplay(key, undefined)).toBeUndefined()
    await probeWith(key, 'unknown', 3)

    expect(heldCodexProbeReplay(key, undefined)?.updatedAt).toBe(3)
    const { probe, result } = await probeWith(key, 'unknown', 4)
    expect(probe).not.toHaveBeenCalled()
    expect(result?.updatedAt).toBe(3)
  })

  it('holds at once on an explicit 401 reply and never counts probes that sent nothing', async () => {
    const refusedKey = `home-b\n${++nextBearer}`
    await probeWith(refusedKey, 'refused')
    expect(heldCodexProbeReplay(refusedKey, undefined)).not.toBeUndefined()

    const offlineKey = `home-c\n${++nextBearer}`
    for (let i = 0; i < 5; i++) {
      await probeWith(offlineKey, 'none')
      await probeWith(offlineKey, 'unavailable')
    }
    expect(heldCodexProbeReplay(offlineKey, undefined)).toBeUndefined()
  })

  it('reserves a single reset readback only for a held configured command', async () => {
    const key = 'custom-reset-home'
    const readback = { afterConfirmedReset: true }
    await runGuardedCodexProbe(key, undefined, async (report) => {
      report('refused', true)
      return failure(1)
    })
    expect(heldCodexProbeReplay(key, undefined)?.updatedAt).toBe(1)
    expect(
      heldCodexProbeReplay(key, { ...readback, resolveHostCommand: async () => null })?.updatedAt
    ).toBe(1)
    expect(heldCodexProbeReplay(key, readback)).toBeUndefined()
    const read = await runGuardedCodexProbe(key, readback, async (report) => {
      report('unavailable')
      return failure(2)
    })
    expect(read?.updatedAt).toBe(2)
    expect(heldCodexProbeReplay(key, readback)?.updatedAt).toBe(1)

    const stock = 'stock-reset-home'
    await probeWith(stock, 'refused', 3)
    expect(heldCodexProbeReplay(stock, readback)?.updatedAt).toBe(3)
  })

  it('passes a Refresh to a held direct GET when its probe could not reach the provider', async () => {
    const home = '/tmp/probe-refresh-home'
    const key = `${home}\n${++nextBearer}`
    await probeWith(key, 'refused')
    const init = bearerInit()
    const refused = backend(401)
    for (let i = 0; i < 3; i++) {
      await sendGuardedCodexGet(USAGE_URL, init, { codexHomePath: home }, refused)
    }
    const options = { codexHomePath: home }

    await withCodexUsageRetry(async () => {
      expect(heldCodexProbeReplay(key, options)).toBeUndefined()
      const launchFailed = vi.fn(async (onContact: (contact: CodexProbeContact) => void) => {
        onContact('none')
        return failure(0)
      })
      await runGuardedCodexProbe(key, options, launchFailed)
      expect(launchFailed).toHaveBeenCalledTimes(1)
      await sendGuardedCodexGet(USAGE_URL, init, options, refused)
    })
    expect(refused).toHaveBeenCalledTimes(4)

    await withCodexUsageRetry(async () => {
      const refusedAgain = vi.fn(async (onContact: (contact: CodexProbeContact) => void) => {
        onContact('refused')
        return failure(0)
      })
      await runGuardedCodexProbe(key, options, refusedAgain)
      expect(refusedAgain).toHaveBeenCalledTimes(1)
      // The probe reached the provider, so this Refresh sends nothing more.
      await sendGuardedCodexGet(USAGE_URL, init, options, refused)
    })
    expect(refused).toHaveBeenCalledTimes(4)

    await withCodexUsageRetry(async () => {
      const outage = vi.fn(async (onContact: (contact: CodexProbeContact) => void) => {
        onContact('unavailable')
        return failure(0)
      })
      await runGuardedCodexProbe(key, options, outage)
      expect(outage).toHaveBeenCalledTimes(1)
      // A provider 429 or 5xx is a reply, so it spends the Refresh too.
      await sendGuardedCodexGet(USAGE_URL, init, options, refused)
    })
    expect(refused).toHaveBeenCalledTimes(4)
  })

  it('keys a home by its stored tokens, not other auth.json fields', async () => {
    const tokens = { access_token: 'a1', refresh_token: 'r1', account_id: 'acct' }
    const home = newHome({ tokens, last_refresh: '2026-12-01T00:00:00Z' })
    const before = await codexProbeKey({ codexHomePath: home })

    writeFileSync(
      join(home, 'auth.json'),
      JSON.stringify({ tokens, last_refresh: '2026-12-09T00:00:00Z' })
    )
    expect(await codexProbeKey({ codexHomePath: home })).toBe(before)

    writeFileSync(
      join(home, 'auth.json'),
      JSON.stringify({ tokens: { ...tokens, access_token: 'a2' } })
    )
    expect(await codexProbeKey({ codexHomePath: home })).not.toBe(before)
  })
})

describe('classifyCodexProbeContact', () => {
  const upstream = (status: string) =>
    `failed to fetch codex rate limits: GET https://chatgpt.com/backend-api/wham/usage failed: ${status}; content-type=application/json; body={}`
  const upstream401 = upstream('401 Unauthorized')

  it.each([
    [{ kind: 'ok' }, true, 'ok'],
    [{ kind: 'timeout' }, false, 'none'],
    [{ kind: 'spawn-error' }, false, 'none'],
    [{ kind: 'exit' }, false, 'none'],
    [{ kind: 'rpc-error', message: 'error sending request for url' }, true, 'none'],
    [{ kind: 'rpc-error', message: upstream401 }, true, 'refused'],
    [{ kind: 'rpc-error', message: upstream('429 Too Many Requests') }, true, 'unavailable'],
    [{ kind: 'rpc-error', message: upstream('503 Service Unavailable') }, true, 'unavailable'],
    [{ kind: 'rpc-error', message: upstream('403 Forbidden') }, true, 'unknown'],
    [{ kind: 'rpc-error', message: `Codex said: ${upstream401}` }, true, 'unknown'],
    [{ kind: 'exit', message: undefined }, true, 'unknown'],
    [{ kind: 'timeout' }, true, 'unknown']
  ] as const)('%o sent=%s is %s', (response, requestSent, contact) => {
    expect(classifyCodexProbeContact(response, requestSent)).toBe(contact)
  })
})
