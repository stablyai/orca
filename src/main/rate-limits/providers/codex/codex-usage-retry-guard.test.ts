import { rmSync } from 'node:fs'
import { afterAll, describe, expect, it, vi } from 'vitest'
import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { CodexProbeContact } from './codex-rpc-failure-kind'
import {
  heldCodexProbeReplay,
  runGuardedCodexProbe,
  sendGuardedCodexGet
} from './codex-usage-retry-guard'

const USAGE_URL = 'https://chatgpt.com/backend-api/wham/usage'
const CREDITS_URL = 'https://chatgpt.com/backend-api/wham/rate-limit-reset-credits'
let nextBearer = 0
const homes: string[] = []
afterAll(() => homes.forEach((home) => rmSync(home, { recursive: true, force: true })))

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
})
