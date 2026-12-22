import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { CredentialChangeWatcher, hostCredentialWatchPaths } from './credential-change-fingerprint'
import { grokCredentialWatchPaths } from './credential-watch-paths'

let home: string
let authPath: string

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'orca-grok-watch-'))
  authPath = join(home, 'auth.json')
  writeFileSync(authPath, '{"fake":1}')
})

afterEach(() => {
  rmSync(home, { recursive: true, force: true })
})

const grokError = { provider: 'grok', status: 'error' } as ProviderRateLimits

it('watches auth.json under the resolved Grok home', () => {
  expect(grokCredentialWatchPaths(home)).toEqual([authPath])
  expect(hostCredentialWatchPaths('grok', home)).toEqual([authPath])
})

it('wakes a Grok-only refetch and resets backoff when auth.json changes while Grok is in error', async () => {
  const watcher = new CredentialChangeWatcher()
  await watcher.watchHost('grok', 'host', home)
  const resetBackoff = vi.fn()
  const fetchProvider = vi.fn(async () => {})
  const dispatch = (): Promise<void> =>
    watcher.refreshAndDispatch({
      getLimits: () => grokError,
      canContinue: () => true,
      isEligible: () => true,
      canDeferToFullPlan: () => false,
      resetBackoff,
      fetchProvider
    })

  await dispatch()
  expect(fetchProvider).not.toHaveBeenCalled()

  writeFileSync(authPath, '{"fake":2,"rotated":true}')
  await dispatch()
  expect(resetBackoff).toHaveBeenCalledWith('grok', expect.any(Number))
  expect(fetchProvider.mock.calls).toEqual([['grok']])

  await dispatch()
  expect(fetchProvider).toHaveBeenCalledTimes(1)
})

it('ignores Grok auth changes while Grok is healthy', async () => {
  const watcher = new CredentialChangeWatcher()
  await watcher.watchHost('grok', 'host', home)
  writeFileSync(authPath, '{"fake":3,"rotated":true}')
  const fetchProvider = vi.fn(async () => {})
  await watcher.refreshAndDispatch({
    getLimits: () => ({ provider: 'grok', status: 'ok' }) as ProviderRateLimits,
    canContinue: () => true,
    isEligible: () => true,
    canDeferToFullPlan: () => false,
    resetBackoff: vi.fn(),
    fetchProvider
  })
  expect(fetchProvider).not.toHaveBeenCalled()
})
