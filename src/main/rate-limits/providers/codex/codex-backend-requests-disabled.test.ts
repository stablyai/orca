import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

const { httpFetch, spawn } = vi.hoisted(() => ({ httpFetch: vi.fn(), spawn: vi.fn() }))
vi.mock('../../../network/http-client', () => ({ getMainHttpClient: () => ({ fetch: httpFetch }) }))
vi.mock('../../../worker-thread-child-process/worker-thread-child-process', () => ({
  spawnProcessOnWorkerThread: spawn
}))

import { consumeCodexRateLimitResetCredit, fetchCodexRateLimits } from './codex-fetcher'

const homes: string[] = []
afterAll(() => homes.forEach((home) => rmSync(home, { recursive: true, force: true })))

function signedInHome(): string {
  const home = mkdtempSync(join(tmpdir(), 'codex-backend-off-'))
  homes.push(home)
  const payload = Buffer.from(JSON.stringify({ exp: 4_000_000_000 })).toString('base64url')
  writeFileSync(
    join(home, 'auth.json'),
    JSON.stringify({ tokens: { access_token: `e30.${payload}.sig`, account_id: 'acct' } })
  )
  return home
}

beforeEach(() => {
  httpFetch.mockReset()
  httpFetch.mockResolvedValue(new Response('', { status: 500 }))
  spawn.mockReset()
  spawn.mockImplementation(() => {
    throw new Error('app-server unavailable')
  })
})

describe('Codex usage with ChatGPT backend requests turned off', () => {
  it.each([
    ['falls back to the backend when app-server fails', false, false],
    ['sends nothing when app-server fails', true, false],
    ['reads a backend-only account over HTTP', false, true],
    ['sends nothing for a backend-only account', true, true]
  ])('%s', async (_, backendRequestsDisabled, backendUsageOnly) => {
    await fetchCodexRateLimits({
      codexHomePath: signedInHome(),
      backendUsageOnly,
      backendRequestsDisabled
    })
    expect(httpFetch.mock.calls.length > 0).toBe(!backendRequestsDisabled)
  })

  it('refuses to spend a reset credit', async () => {
    await expect(
      consumeCodexRateLimitResetCredit({
        codexHomePath: signedInHome(),
        idempotencyKey: 'key',
        backendRequestsDisabled: true
      })
    ).rejects.toThrow('turned off')
    expect(httpFetch).not.toHaveBeenCalled()
  })

  it('does not post a redemption when cancelled during authentication', async () => {
    const controller = new AbortController()
    const redemption = consumeCodexRateLimitResetCredit({
      codexHomePath: signedInHome(),
      idempotencyKey: 'key',
      signal: controller.signal
    })
    controller.abort(new Error('Codex backend usage disabled'))

    await expect(redemption).rejects.toThrow('Codex backend usage disabled')
    expect(httpFetch).not.toHaveBeenCalled()
  })
})
