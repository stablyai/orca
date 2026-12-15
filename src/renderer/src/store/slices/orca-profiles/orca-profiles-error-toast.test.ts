// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { toastError, toastSuccess, toastDismiss } = vi.hoisted(() => ({
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
  toastDismiss: vi.fn()
}))
vi.mock('sonner', () => ({
  toast: { error: toastError, success: toastSuccess, dismiss: toastDismiss }
}))

import { useAppStore } from '@/store/index'

function stubProfiles(orcaProfiles: Record<string, unknown>): void {
  vi.stubGlobal('api', { orcaProfiles })
}

describe('Orca profile IPC failure toasts', () => {
  beforeEach(() => {
    toastError.mockClear()
    toastSuccess.mockClear()
    toastDismiss.mockClear()
    useAppStore.setState({ orcaProfileAuthStatus: null, orcaProfileSignInError: null })
  })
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

  it('keeps a sign-in refusal visible in-app and in a persistent toast until retried or connected', async () => {
    const refusal = "Remove these bots' connectors or move the bots first: Bug investigation."
    const signedOutAuth = {
      activeProfileId: 'local-default',
      configured: true,
      state: 'local' as const,
      persistence: 'none' as const
    }
    const connectCurrent = vi
      .fn()
      .mockResolvedValueOnce({ status: 'failed', auth: signedOutAuth, error: refusal })
      .mockResolvedValueOnce({
        status: 'connected',
        auth: { ...signedOutAuth, state: 'connected' as const },
        activeProfileId: 'local-default',
        profiles: []
      })
    stubProfiles({ connectCurrent })

    await useAppStore.getState().connectCurrentOrcaProfile()

    expect(useAppStore.getState().orcaProfileSignInError).toBe(refusal)
    expect(toastError).toHaveBeenCalledOnce()
    expect(toastError.mock.calls[0]?.[1]).toMatchObject({
      id: 'orca-profile-sign-in-error',
      description: refusal,
      duration: Infinity
    })

    await useAppStore.getState().connectCurrentOrcaProfile()

    expect(useAppStore.getState().orcaProfileSignInError).toBeNull()
    expect(toastDismiss).toHaveBeenCalledWith('orca-profile-sign-in-error')
  })

  it('surfaces a sign-in refusal even when switching from an already connected account', async () => {
    const refusal = "Remove these bots' connectors or move the bots first: Ops bot."
    const connectedAuth = {
      activeProfileId: 'local-default',
      configured: true,
      state: 'connected' as const,
      persistence: 'encrypted' as const
    }
    useAppStore.setState({ orcaProfileAuthStatus: connectedAuth })
    stubProfiles({
      connectCurrent: vi
        .fn()
        .mockResolvedValue({ status: 'failed', auth: connectedAuth, error: refusal })
    })

    await useAppStore.getState().connectCurrentOrcaProfile()

    expect(useAppStore.getState().orcaProfileSignInError).toBe(refusal)
    expect(toastError).toHaveBeenCalledOnce()
    expect(toastError.mock.calls[0]?.[1]).toMatchObject({
      id: 'orca-profile-sign-in-error',
      description: refusal,
      duration: Infinity
    })
  })
})
