// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { useIntegrationProviderStatusRefresh } from './use-integration-provider-status-refresh'

describe('integration provider status', () => {
  beforeEach(() => {
    useAppStore.setState({
      preflightStatus: null,
      preflightStatusContextKey: null,
      checkLinearConnection: async () => {},
      checkJiraConnection: async () => {}
    })
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  it('re-asks the host on reopen, so a later gh sign-in replaces the stored verdict', async () => {
    let signedIn = false
    // The host owns caching; this stands for its answer once its short retry window has passed.
    const check = async () => ({
      git: { installed: true },
      gh: { installed: true, authenticated: signedIn }
    })
    vi.stubGlobal('api', { preflight: { check } })
    const open = async () => {
      const view = renderHook(() => useIntegrationProviderStatusRefresh())
      await act(async () => {})
      return view
    }

    const first = await open()
    expect(useAppStore.getState().preflightStatus?.gh.authenticated).toBe(false)
    first.unmount()

    signedIn = true
    await open()

    expect(useAppStore.getState().preflightStatus?.gh.authenticated).toBe(true)
  })

  it('does not re-ask on reopen once gh is signed in and glab is absent', async () => {
    const check = vi.fn(async () => ({
      git: { installed: true },
      gh: { installed: true, authenticated: true },
      glab: { installed: false, authenticated: false }
    }))
    vi.stubGlobal('api', { preflight: { check } })

    renderHook(() => useIntegrationProviderStatusRefresh()).unmount()
    await act(async () => {})
    renderHook(() => useIntegrationProviderStatusRefresh())
    await act(async () => {})

    expect(check).toHaveBeenCalledTimes(1)
  })
})
