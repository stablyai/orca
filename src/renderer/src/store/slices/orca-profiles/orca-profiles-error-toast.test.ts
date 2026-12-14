// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { toastError } = vi.hoisted(() => ({ toastError: vi.fn() }))
vi.mock('sonner', () => ({ toast: { error: toastError, success: vi.fn() } }))

import { useAppStore } from '@/store/index'

function stubProfiles(orcaProfiles: Record<string, unknown>): void {
  vi.stubGlobal('api', { orcaProfiles })
}

describe('Orca profile IPC failure toasts', () => {
  beforeEach(() => toastError.mockClear())
  afterEach(() => vi.unstubAllGlobals())

  it('shows the create reason without Electron’s invoke wrapper', async () => {
    stubProfiles({
      createLocal: vi
        .fn()
        .mockRejectedValue(
          new Error(
            "Error invoking remote method 'orcaProfiles:createLocal': Error: A profile named Work already exists"
          )
        )
    })

    expect(await useAppStore.getState().createLocalOrcaProfile('Work')).toBeNull()
    expect(toastError).toHaveBeenCalledOnce()
    expect(toastError.mock.calls[0]?.[1]).toMatchObject({
      description: 'A profile named Work already exists'
    })
  })

  it('shows the cloud sign-in reason without Electron’s invoke wrapper', async () => {
    stubProfiles({
      createCloudLinked: vi
        .fn()
        .mockRejectedValue(
          new Error(
            "Error invoking remote method 'orcaProfiles:createCloudLinked': Error: Sign-in was cancelled"
          )
        )
    })

    expect(await useAppStore.getState().createCloudLinkedOrcaProfile({})).toBeNull()
    expect(toastError).toHaveBeenCalledOnce()
    expect(toastError.mock.calls[0]?.[1]).toMatchObject({
      description: 'Sign-in was cancelled'
    })
  })
})
