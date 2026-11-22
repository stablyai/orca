import { describe, expect, it, vi } from 'vitest'
import type { CloudWorkspacesService } from '../cloud-workspaces/cloud-workspaces-service'
import { createBotWorkspaceOpener } from './bot-workspace-open'

const TARGET = {
  runId: 'cbr_0123456789abcdef01234567',
  workspaceId: 'cbw_0123456789abcdef01234567'
}

function setup(refuse?: { status: number; error: string; reason?: string }) {
  let minted = 0
  const access = vi.fn(async (_target: typeof TARGET, action: string) => ({
    ok: true as const,
    value: { assertion: `assert-${action}-${++minted}`, sandboxId: 'sbx_1' }
  }))
  const wake = vi.fn(async () =>
    refuse ? { ok: false as const, ...refuse } : { ok: true as const, value: undefined }
  )
  const openGrant = vi.fn(async () => ({
    ok: true as const,
    value: { grantId: 'grant_1', pairingCode: 'orca://pair/abc' }
  }))
  const setLeaseHeaders = vi.fn()
  const service = { wake, openGrant, setLeaseHeaders } as unknown as CloudWorkspacesService
  const opener = createBotWorkspaceOpener({ access, service: async () => service })
  return { opener, access, wake, openGrant, setLeaseHeaders }
}

describe('bot workspace open', () => {
  it('wakes and pairs with a fresh assertion on each Sandbox Control call', async () => {
    const { opener, access, wake, openGrant, setLeaseHeaders } = setup()
    const opened = await opener.open(TARGET)
    expect(opened).toEqual({
      ok: true,
      value: { sandboxId: 'sbx_1', grantId: 'grant_1', pairingCode: 'orca://pair/abc' }
    })
    expect(access.mock.calls.map(([, action]) => action)).toEqual(['wake', 'grant'])
    expect(wake).toHaveBeenCalledWith('sbx_1', { 'x-orca-bot-access': 'assert-wake-1' })
    expect(openGrant).toHaveBeenCalledWith('sbx_1', { 'x-orca-bot-access': 'assert-grant-2' })
    // The lease heartbeat mints its own assertion each renewal.
    const leaseHeaders = setLeaseHeaders.mock.calls[0][1] as () => Promise<unknown>
    expect(await leaseHeaders()).toEqual({ 'x-orca-bot-access': 'assert-lease-3' })
  })

  it('mints a fresh assertion once when Sandbox Control says the generation is stale', async () => {
    const { opener, access, wake } = setup()
    wake.mockResolvedValueOnce({
      ok: false,
      error: 'forbidden',
      reason: 'writer_generation_stale',
      status: 403
    } as never)
    expect((await opener.open(TARGET)).ok).toBe(true)
    expect(access.mock.calls.map(([, action]) => action)).toEqual(['wake', 'wake', 'grant'])
  })

  it('reads no_takeover as a takeover that ended, and stops', async () => {
    const { opener, openGrant } = setup({ status: 403, error: 'forbidden', reason: 'no_takeover' })
    expect(await opener.open(TARGET)).toEqual({
      ok: false,
      error: { code: 'takeover_not_active', reason: 'no_takeover', status: 403 }
    })
    expect(openGrant).not.toHaveBeenCalled()
  })
})
