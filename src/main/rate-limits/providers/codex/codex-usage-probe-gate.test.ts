import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, expect, it } from 'vitest'
import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  clearCodexCredentialStoreSignedOut,
  codexCredentialStoreHome,
  isCodexCredentialStoreSignedOutBackedOff
} from './codex-credential-store-signed-out-backoff'
import { readCodexUsageThroughProcessGate } from './codex-usage-probe-gate'

beforeEach(() => clearCodexCredentialStoreSignedOut())

it.each([
  ['home', true],
  ['all', false]
] as const)(
  'ignores a signed-out probe invalidated by a clear (%s)',
  async (scope, otherHomeBackedOff) => {
    const store = codexCredentialStoreHome(
      join(tmpdir(), 'codex-refresh-race'),
      'cli_auth_credentials_store = "keyring"\n'
    )
    const started = Promise.withResolvers<void>()
    const otherStarted = Promise.withResolvers<void>()
    const reply = Promise.withResolvers<ProviderRateLimits>()
    const stalePoll = readCodexUsageThroughProcessGate(store.home, store, () => {
      started.resolve()
      return reply.promise
    })
    const otherStore = codexCredentialStoreHome(
      join(tmpdir(), 'codex-refresh-race-other'),
      'cli_auth_credentials_store = "keyring"\n'
    )
    const otherPoll = readCodexUsageThroughProcessGate(otherStore.home, otherStore, () => {
      otherStarted.resolve()
      return reply.promise
    })
    await Promise.all([started.promise, otherStarted.promise])

    clearCodexCredentialStoreSignedOut(scope === 'home' ? store.home : undefined)
    const refreshed = readCodexUsageThroughProcessGate(store.home, store, async () => ({
      provider: 'codex',
      session: null,
      weekly: { usedPercent: 37, windowMinutes: 10080, resetsAt: null, resetDescription: null },
      updatedAt: 0,
      error: null,
      status: 'ok'
    }))
    reply.resolve({
      provider: 'codex',
      session: null,
      weekly: null,
      updatedAt: 0,
      error: 'codex account authentication required to read rate limits',
      status: 'error'
    })

    await Promise.all([stalePoll, otherPoll])
    expect(await refreshed).toMatchObject({ status: 'ok', weekly: { usedPercent: 37 } })
    expect(isCodexCredentialStoreSignedOutBackedOff(store)).toBe(false)
    expect(isCodexCredentialStoreSignedOutBackedOff(otherStore)).toBe(otherHomeBackedOff)
  }
)
