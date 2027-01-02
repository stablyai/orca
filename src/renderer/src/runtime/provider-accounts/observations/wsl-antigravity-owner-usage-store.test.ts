import { expect, it, vi } from 'vitest'
import { createEmptyRateLimitState } from '#shared/agent-usage/rate-limits/rate-limit-state-factory'
import {
  buildStatusBarUsageSettings,
  getVisibleUsageProvider
} from '../../../components/status-bar/composition/status-bar-provider-visibility'
import { wslOwnerRateLimits } from '../../../components/status-bar/usage/wsl-owner-rate-limits'
import { callAntigravityAccounts } from '../sign-in/runtime-antigravity-accounts-client'
import {
  readWslAntigravityOwnerUsage,
  requestWslAntigravityOwnerUsage
} from './wsl-antigravity-owner-usage-store'

vi.mock('../../rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async () => ({ accounts: [{ id: 'active' }], resolvedWslDistro: 'Ubuntu' })
}))

it('drops only ownerless quota when a WSL list recovers, without another request, keeping the item visible', async () => {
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
    const recovered = readWslAntigravityOwnerUsage('ubuntu')
    expect(recovered?.usage).toMatchObject({
      kind: 'read',
      reading: {
        provider: 'antigravity',
        status: 'error',
        weekly: null,
        usageMetadata: { authProvenance: 'wsl:ubuntu' }
      }
    })
    const empty = { kind: 'value', reading: null } as const
    const rateLimits = wslOwnerRateLimits(
      createEmptyRateLimitState({}),
      'Ubuntu',
      {
        claude: empty,
        codex: empty,
        antigravity: {
          kind: 'value',
          reading: recovered?.usage.kind === 'read' ? recovered.usage.reading : null
        }
      },
      { ownerLabel: 'Ubuntu', notShown: 'x' },
      undefined,
      recovered?.accounts ?? []
    )
    const settings = buildStatusBarUsageSettings({
      rateLimits,
      settings: null,
      remoteOwned: true,
      isWslOwner: true,
      detectedAgentIds: ['antigravity']
    })
    expect(getVisibleUsageProvider('antigravity', rateLimits.antigravity, settings)?.status).toBe(
      'error'
    )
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

it('keeps stopped unnamed quota only until the saved accounts become readable', async () => {
  const now = 1_700_000_000_000
  vi.useFakeTimers({ toFake: ['Date'], now })
  const error = "WSL distro 'Alpine' is not running. Open a terminal in it to start it."
  const usageMetadata = {
    authProvenance: 'wsl:alpine:accounts-unreadable',
    account: { id: null, email: null }
  }
  const reading = {
    provider: 'antigravity',
    status: 'ok',
    updatedAt: now,
    session: null,
    weekly: { usedPercent: 42, resetsAt: null },
    usageMetadata
  }
  const stopped = { ...reading, status: 'unavailable', weekly: null, error }
  const read = vi
    .fn()
    .mockResolvedValueOnce({ accounts: [], reading })
    .mockResolvedValueOnce({ accounts: [], reading: stopped })
    .mockResolvedValueOnce({
      accounts: [{ accountId: 'active', active: true }],
      reading: { ...stopped, usageMetadata: { authProvenance: 'wsl:alpine' } }
    })
  vi.stubGlobal('window', { api: { rateLimits: { readAntigravityUsageForTarget: read } } })
  try {
    await requestWslAntigravityOwnerUsage('Alpine')
    await requestWslAntigravityOwnerUsage('Alpine', true)
    expect(readWslAntigravityOwnerUsage('alpine')?.usage).toMatchObject({
      reading: { status: 'error', error, weekly: { usedPercent: 42 }, usageMetadata }
    })
    await requestWslAntigravityOwnerUsage('Alpine', true)
    expect(readWslAntigravityOwnerUsage('alpine')).toMatchObject({
      accounts: [{ accountId: 'active' }],
      usage: { reading: { error, weekly: null } }
    })

    read
      .mockResolvedValueOnce({ accounts: [], reading })
      .mockResolvedValue({ accounts: [], reading: stopped })
    await requestWslAntigravityOwnerUsage('Alpine', true)
    await requestWslAntigravityOwnerUsage('Alpine', true)
    await callAntigravityAccounts(
      { kind: 'local' },
      { runtime: 'wsl', wslDistro: 'Alpine' },
      'List'
    )
    expect(readWslAntigravityOwnerUsage('alpine')?.usage).toMatchObject({
      reading: { error, weekly: null }
    })
  } finally {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  }
})
