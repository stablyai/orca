// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDefaultUIState } from '../../../../shared/orca-profiles/constants'
import type { OrcaProfileAuthStatus } from '../../../../shared/orca-profiles/orca-profiles'
import type { PersistedUIState } from '../../../../shared/orca-profiles/persisted-ui-state-types'
import { useAppStore } from '../../store/index'
import { UnexpectedSignoutCard } from './UnexpectedSignoutCard'

const initial = useAppStore.getState()

const SAMPLE_CLOUD = {
  cloudProfileId: 'cp-sample-1',
  userId: 'user-sample-1',
  email: 'sample@example.test',
  linkedAt: 1_700_000_000_000
}

function reconnectStatus(unexpectedSignoutEventId?: string): OrcaProfileAuthStatus {
  return {
    activeProfileId: 'local-default',
    configured: true,
    state: 'reconnect-required',
    persistence: 'none',
    cloud:
      unexpectedSignoutEventId === undefined
        ? SAMPLE_CLOUD
        : { ...SAMPLE_CLOUD, unexpectedSignoutEventId }
  }
}

const CONNECTED_STATUS: OrcaProfileAuthStatus = {
  activeProfileId: 'local-default',
  configured: true,
  state: 'connected',
  persistence: 'encrypted',
  cloud: SAMPLE_CLOUD
}

const EXPLICIT_SIGNED_OUT_STATUS: OrcaProfileAuthStatus = {
  activeProfileId: 'local-default',
  configured: true,
  state: 'local',
  persistence: 'none'
}

function setDocumentVisibility(state: DocumentVisibilityState): void {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    value: state
  })
}

async function flushMicrotasks(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
  })
}

function createHarness(initialUI: Partial<PersistedUIState> = {}) {
  let persistedUI: PersistedUIState = { ...getDefaultUIState(), ...initialUI }
  let currentAuthStatus: OrcaProfileAuthStatus = CONNECTED_STATUS

  const uiSet = vi.fn(async (patch: Partial<PersistedUIState>) => {
    persistedUI = { ...persistedUI, ...patch }
  })
  const authStatus = vi.fn(async () => currentAuthStatus)

  Reflect.set(window, 'api', {
    ui: { set: uiSet },
    orcaProfiles: { authStatus }
  })

  const launch = (status: OrcaProfileAuthStatus): ReturnType<typeof render> => {
    cleanup()
    currentAuthStatus = status
    useAppStore.setState(initial, true)
    useAppStore.getState().hydratePersistedUI(persistedUI, 'startup')
    uiSet.mockClear()
    useAppStore.setState({ persistedUIReady: true })
    return render(<UnexpectedSignoutCard />)
  }

  const pushAuthStatus = async (status: OrcaProfileAuthStatus): Promise<void> => {
    currentAuthStatus = status
    await act(async () => {
      await useAppStore.getState().fetchOrcaProfileAuthStatus()
    })
  }

  return {
    launch,
    pushAuthStatus,
    uiSet,
    getPersistedUI: () => persistedUI
  }
}

describe('UnexpectedSignoutCard event-based visibility wiring', () => {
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

  it('defers recording first event while hidden, shows once revealed, and stays hidden across restarts while unresolved', async () => {
    setDocumentVisibility('hidden')
    const harness = createHarness()

    harness.launch(reconnectStatus('event-revoked-alpha'))
    await flushMicrotasks()

    expect(useAppStore.getState().dismissedUnexpectedSignoutVersion).toBeNull()
    expect(harness.uiSet).not.toHaveBeenCalled()
    expect(screen.queryByText("You've been signed out")).toBeNull()

    act(() => {
      setDocumentVisibility('visible')
      document.dispatchEvent(new Event('visibilitychange'))
    })

    expect(await screen.findByText("You've been signed out")).toBeTruthy()
    await waitFor(() => {
      expect(harness.getPersistedUI().dismissedUnexpectedSignoutVersion).toBe('event-revoked-alpha')
    })

    // Restart while the same sign-out event is still unresolved: card must not re-show.
    harness.launch(reconnectStatus('event-revoked-alpha'))
    await flushMicrotasks()

    expect(screen.queryByText("You've been signed out")).toBeNull()
  })

  it('hides immediately when dismissed and stays hidden after restart', async () => {
    const harness = createHarness()

    harness.launch(reconnectStatus('event-revoked-dismiss'))
    expect(await screen.findByText("You've been signed out")).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(screen.queryByText("You've been signed out")).toBeNull()
    expect(harness.getPersistedUI().dismissedUnexpectedSignoutVersion).toBe('event-revoked-dismiss')

    harness.launch(reconnectStatus('event-revoked-dismiss'))
    await flushMicrotasks()
    expect(screen.queryByText("You've been signed out")).toBeNull()
  })

  it('shows again for a new unexpected sign-out event after signing back in (in-session and across restarts)', async () => {
    const harness = createHarness()

    // First unexpected sign-out event shows and is dismissed.
    harness.launch(reconnectStatus('event-revoked-first'))
    expect(await screen.findByText("You've been signed out")).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(screen.queryByText("You've been signed out")).toBeNull()

    // User signs back in, then a second unexpected sign-out occurs in the same app session.
    await harness.pushAuthStatus(CONNECTED_STATUS)
    await harness.pushAuthStatus(reconnectStatus('event-revoked-second'))

    expect(await screen.findByText("You've been signed out")).toBeTruthy()
    await waitFor(() => {
      expect(harness.getPersistedUI().dismissedUnexpectedSignoutVersion).toBe(
        'event-revoked-second'
      )
    })

    // Restarting while the second event is unresolved stays quiet.
    harness.launch(reconnectStatus('event-revoked-second'))
    await flushMicrotasks()
    expect(screen.queryByText("You've been signed out")).toBeNull()

    // Signing back in and experiencing a third event after restart shows again.
    harness.launch(CONNECTED_STATUS)
    await flushMicrotasks()
    await harness.pushAuthStatus(reconnectStatus('event-revoked-third'))

    expect(await screen.findByText("You've been signed out")).toBeTruthy()
    await waitFor(() => {
      expect(harness.getPersistedUI().dismissedUnexpectedSignoutVersion).toBe('event-revoked-third')
    })
  })

  it('never shows for an explicit sign-out', async () => {
    const harness = createHarness()

    harness.launch(CONNECTED_STATUS)
    await flushMicrotasks()
    await harness.pushAuthStatus(EXPLICIT_SIGNED_OUT_STATUS)
    await flushMicrotasks()

    expect(screen.queryByText("You've been signed out")).toBeNull()
    expect(harness.uiSet).not.toHaveBeenCalled()
  })

  it('keeps old dismissedVersion marker data quiet for pre-existing sign-outs while allowing a new event to show', async () => {
    const harness = createHarness({ dismissedUnexpectedSignoutVersion: '1.4.200' })

    // Pre-existing reconnect-required profile with no unexpectedSignoutEventId stays quiet.
    harness.launch(reconnectStatus())
    await flushMicrotasks()

    expect(screen.queryByText("You've been signed out")).toBeNull()
    expect(harness.uiSet).not.toHaveBeenCalled()

    // After signing in, a brand-new unexpected sign-out event after this change still shows once.
    await harness.pushAuthStatus(CONNECTED_STATUS)
    await harness.pushAuthStatus(reconnectStatus('event-revoked-post-upgrade'))

    expect(await screen.findByText("You've been signed out")).toBeTruthy()
    await waitFor(() => {
      expect(harness.getPersistedUI().dismissedUnexpectedSignoutVersion).toBe(
        'event-revoked-post-upgrade'
      )
    })
  })
})
