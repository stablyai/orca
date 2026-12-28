import { expect, it, vi } from 'vitest'
import { callAntigravityAccounts } from '../sign-in/runtime-antigravity-accounts-client'
import {
  readWslAntigravityOwnerUsage,
  requestWslAntigravityOwnerUsage
} from './wsl-antigravity-owner-usage-store'

vi.mock('../../rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async () => ({ accounts: [{ id: 'active' }], resolvedWslDistro: 'Ubuntu' })
}))

it('drops only ownerless quota when a WSL list recovers, without another request', async () => {
  const read = vi.fn(async ({ wslDistro }: { wslDistro: string }) => ({
    accounts: [],
    reading: {
      provider: 'antigravity',
      status: 'ok',
      usageMetadata: {
        authProvenance:
          wslDistro === 'Ubuntu' ? 'wsl:ubuntu:accounts-unreadable' : 'wsl:debian:account:active'
      }
    }
  }))
  vi.stubGlobal('window', { api: { rateLimits: { readAntigravityUsageForTarget: read } } })
  try {
    await requestWslAntigravityOwnerUsage('Ubuntu')
    await requestWslAntigravityOwnerUsage('Debian')
    const named = readWslAntigravityOwnerUsage('debian')
    expect(readWslAntigravityOwnerUsage('ubuntu')?.usage).toMatchObject({
      kind: 'read',
      reading: { status: 'ok' }
    })
    await callAntigravityAccounts({ kind: 'local' }, { runtime: 'wsl', wslDistro: null }, 'List')
    expect(readWslAntigravityOwnerUsage('ubuntu')?.usage).toEqual({ kind: 'read', reading: null })
    await callAntigravityAccounts(
      { kind: 'local' },
      { runtime: 'wsl', wslDistro: 'Debian' },
      'List'
    )
    expect(readWslAntigravityOwnerUsage('debian')).toBe(named)
    expect(read).toHaveBeenCalledTimes(2)
  } finally {
    vi.unstubAllGlobals()
  }
})
