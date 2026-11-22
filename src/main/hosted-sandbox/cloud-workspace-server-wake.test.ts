import { describe, expect, it, vi } from 'vitest'

vi.mock('../ipc/runtime-environments/managed-orcad/runtime-environment-recipe-vm-wake', () => ({
  openRecipeVmEnvironment: vi.fn(),
  recipeVmOf: vi.fn()
}))
vi.mock('../ipc/runtime-environments/runtime-environments', () => ({
  invalidateRuntimeEnvironmentTransport: vi.fn(async () => {})
}))

import { wakePairedCloudSandbox, type PairedWakeService } from './cloud-workspace-server-wake'

const NO_WAIT = { timeoutMs: 9, pollMs: 3, sleep: async () => {} }

function service(statuses: string[], archivedAt: number | null = null) {
  let reads = 0
  return {
    get: vi.fn<PairedWakeService['get']>(async () => ({
      ok: true,
      value: { status: statuses[Math.min(reads++, statuses.length - 1)], archivedAt }
    })),
    wake: vi.fn<PairedWakeService['wake']>(async () => ({ ok: true, value: undefined }))
  }
}

describe('wakePairedCloudSandbox', () => {
  it('leaves a running sandbox alone', async () => {
    const s = service(['running'])
    await wakePairedCloudSandbox(s, 'sbx_1', NO_WAIT)
    expect(s.wake).not.toHaveBeenCalled()
  })

  it('wakes a sleeping sandbox and waits until it runs', async () => {
    const s = service(['suspended', 'resuming', 'running'])
    await wakePairedCloudSandbox(s, 'sbx_1', NO_WAIT)
    expect(s.wake).toHaveBeenCalledWith('sbx_1')
    expect(s.get).toHaveBeenCalledTimes(3)
  })

  it('refuses an archived sandbox, and one that never comes up', async () => {
    await expect(
      wakePairedCloudSandbox(service(['suspended'], 5), 'sbx_1', NO_WAIT)
    ).rejects.toThrow('archived')
    await expect(
      wakePairedCloudSandbox(service(['suspended', 'resuming']), 'sbx_1', NO_WAIT)
    ).rejects.toThrow('it is resuming')
  })

  it('says what the control plane refused', async () => {
    const s = service(['suspended'])
    s.wake.mockResolvedValueOnce({ ok: false, error: 'entitlement_denied' })
    await expect(wakePairedCloudSandbox(s, 'sbx_1', NO_WAIT)).rejects.toThrow('entitlement_denied')
  })
})
