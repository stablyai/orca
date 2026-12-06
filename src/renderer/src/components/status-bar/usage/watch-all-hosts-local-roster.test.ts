// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { watchAllHostsLocalRoster } from './watch-all-hosts-local-roster'
import type { ProviderAccountsSnapshot } from '@/runtime/provider-accounts/observations/runtime-provider-accounts-client'

afterEach(() => vi.useRealTimers())

it('publishes the healthy provider at the deadline and accepts a late result', async () => {
  vi.useFakeTimers()
  let finishCodex!: (value: ProviderAccountsSnapshot['codex']) => void
  const codex = new Promise<ProviderAccountsSnapshot['codex']>((resolve) => {
    finishCodex = resolve
  })
  const claude = { accounts: [], activeAccountId: 'claude-id' }
  Object.assign(window, {
    api: { claudeAccounts: { list: async () => claude }, codexAccounts: { list: () => codex } }
  })
  const snapshots: ProviderAccountsSnapshot[] = []
  const watcher = watchAllHostsLocalRoster({
    onSnapshot: (snapshot) => snapshots.push(snapshot),
    onUnavailable: () => {}
  })
  await vi.advanceTimersByTimeAsync(15_000)
  expect(snapshots.map((s) => [s.claude.activeAccountId, s.failedProviders])).toEqual([
    ['claude-id', ['codex']]
  ])
  finishCodex({ accounts: [], activeAccountId: 'codex-id' })
  await vi.advanceTimersByTimeAsync(0)
  expect(snapshots.map((s) => [s.codex.activeAccountId, s.failedProviders ?? []])).toEqual([
    [null, ['codex']],
    ['codex-id', []]
  ])
  watcher.close()
})
