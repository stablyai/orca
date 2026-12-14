// @vitest-environment happy-dom
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OrcaProfileAuthStatus } from '../../../../shared/orca-profiles/orca-profiles'
import { useAppStore } from '../../store/index'
import { UnexpectedSignoutCard } from './UnexpectedSignoutCard'

const initial = useAppStore.getState()

const RECONNECT_AUTH_STATUS: OrcaProfileAuthStatus = {
  activeProfileId: 'local-default',
  configured: true,
  state: 'reconnect-required',
  persistence: 'encrypted',
  cloud: {
    cloudProfileId: 'cloud-1',
    userId: 'user-1',
    email: 'dev@example.com',
    linkedAt: 1_700_000_000_000
  }
}

function setDocumentVisibility(state: DocumentVisibilityState): void {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    value: state
  })
}

function installApis(): { uiSet: ReturnType<typeof vi.fn> } {
  const uiSet = vi.fn(async () => {})
  Reflect.set(window, 'api', {
    updater: {
      getVersion: vi.fn(async () => '1.5.0')
    },
    ui: {
      set: uiSet
    }
  })
  return { uiSet }
}

describe('UnexpectedSignoutCard visibility gating', () => {
  beforeEach(() => {
    setDocumentVisibility('visible')
    useAppStore.setState(initial, true)
  })

  afterEach(() => {
    cleanup()
    setDocumentVisibility('visible')
    useAppStore.setState(initial, true)
    vi.restoreAllMocks()
  })

  it('defers recording first appearance while main is hidden and records it once revealed', async () => {
    setDocumentVisibility('hidden')
    const { uiSet } = installApis()
    useAppStore.setState({
      persistedUIReady: true,
      orcaProfileAuthStatus: RECONNECT_AUTH_STATUS,
      dismissedUnexpectedSignoutVersion: null,
      unexpectedSignoutDismissedVersions: [],
      fetchOrcaProfileAuthStatus: vi.fn(async () => RECONNECT_AUTH_STATUS)
    })

    render(<UnexpectedSignoutCard />)
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(useAppStore.getState().dismissedUnexpectedSignoutVersion).toBeNull()
    expect(useAppStore.getState().unexpectedSignoutDismissedVersions).toEqual([])
    expect(uiSet).not.toHaveBeenCalled()

    act(() => {
      setDocumentVisibility('visible')
      document.dispatchEvent(new Event('visibilitychange'))
    })

    await waitFor(() => {
      expect(useAppStore.getState().dismissedUnexpectedSignoutVersion).toBe('1.5.0')
    })
    expect(uiSet).toHaveBeenCalledWith({ dismissedUnexpectedSignoutVersion: '1.5.0' })
    expect(await screen.findByText("You've been signed out")).toBeTruthy()
  })
})
