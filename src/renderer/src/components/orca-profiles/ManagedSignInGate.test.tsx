// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { ManagedSignInGate } from './ManagedSignInGate'

vi.mock('@/i18n/use-translate', () => ({
  useTranslate: () => (_key: string, fallback: string) => fallback
}))

describe('ManagedSignInGate initial auth IPC failure', () => {
  const originalApi = window.api

  beforeEach(() => {
    useAppStore.setState({
      orcaProfileAuthStatus: null,
      orcaProfileAuthStatusError: null,
      orcaProfileSignInProgress: null
    })
  })

  afterEach(() => {
    cleanup()
    window.api = originalApi
  })

  it('shows an error state with a Retry button when initial authStatus IPC rejects and recovers on retry', async () => {
    const authStatus = vi
      .fn()
      .mockRejectedValueOnce(new Error('IPC channel unavailable'))
      .mockResolvedValueOnce({
        state: 'local',
        configured: true,
        managedGate: {
          managed: true,
          blocked: true,
          reason: 'sign-in-required',
          source: 'macos-mdm',
          offlineGraceHours: 72
        }
      })

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub only supplies window.api.orcaProfiles fields read by ManagedSignInGate.
    window.api = {
      ...originalApi,
      orcaProfiles: {
        ...originalApi?.orcaProfiles,
        initialManagedDevice: true,
        authStatus
      }
    } as typeof window.api

    render(<ManagedSignInGate />)

    await waitFor(() => {
      expect(screen.getByTestId('managed-signin-gate-error')).toBeTruthy()
    })
    expect(screen.getByRole('alert').textContent).toContain('IPC channel unavailable')
    expect(screen.queryByTestId('managed-signin-gate-loading')).toBeNull()

    fireEvent.click(screen.getByTestId('managed-signin-gate-retry'))

    await waitFor(() => {
      expect(screen.getByTestId('managed-signin-gate')).toBeTruthy()
    })
    expect(authStatus).toHaveBeenCalledTimes(2)
    expect(useAppStore.getState().orcaProfileAuthStatusError).toBeNull()
  })
})
