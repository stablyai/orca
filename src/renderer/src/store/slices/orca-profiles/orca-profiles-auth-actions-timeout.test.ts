import { beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  ConnectCurrentOrcaProfileResult,
  OrcaProfileAuthStatus
} from '../../../../../shared/orca-profiles/orca-profiles'
import { registerSignInNotice } from '@/lib/orca-cloud/sign-in-notice-visibility'
import { createTestStore } from '../../testing/app-store-test-fixture'

const { toastMock } = vi.hoisted(() => {
  const toastMock = Object.assign(vi.fn(), {
    error: vi.fn(),
    info: vi.fn(),
    success: vi.fn(),
    warning: vi.fn()
  })
  return { toastMock }
})

vi.mock('sonner', () => ({ toast: toastMock }))

const signedOut: OrcaProfileAuthStatus = {
  activeProfileId: 'local-default',
  configured: true,
  state: 'local',
  persistence: 'none'
}
const timedOut: ConnectCurrentOrcaProfileResult = { status: 'timed-out', auth: signedOut }
const connectCurrent = vi.fn()

describe('a sign-in that times out', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.stubGlobal('window', { api: { orcaProfiles: { connectCurrent } } })
    connectCurrent.mockResolvedValue(timedOut)
  })

  it('says so calmly in a toast when no inline notice is on screen', async () => {
    const store = createTestStore()
    await store.getState().connectCurrentOrcaProfile()
    expect(toastMock).toHaveBeenCalledWith('Sign-in didn’t finish. Try again.')
    expect(toastMock.error).not.toHaveBeenCalled()
  })

  it('leaves it to the inline notice when one is on screen', async () => {
    const unregister = registerSignInNotice()
    try {
      const store = createTestStore()
      await store.getState().connectCurrentOrcaProfile()
      expect(toastMock).not.toHaveBeenCalled()
      expect(toastMock.error).not.toHaveBeenCalled()
    } finally {
      unregister()
    }
  })
})

describe('a sign-in refused because bots hold the current account', () => {
  const connectedAuth: OrcaProfileAuthStatus = { ...signedOut, state: 'connected' }
  const refusal = "Remove these bots' connectors or move the bots first: Triage."

  beforeEach(() => {
    vi.resetAllMocks()
    vi.stubGlobal('window', { api: { orcaProfiles: { connectCurrent } } })
    connectCurrent.mockResolvedValue({
      status: 'failed',
      auth: connectedAuth,
      error: refusal,
      accountSwitchRefused: true
    } satisfies ConnectCurrentOrcaProfileResult)
  })

  it('says why even while this computer stays signed in to the current account', async () => {
    const store = createTestStore()
    store.setState({ orcaProfileAuthStatus: connectedAuth })
    await store.getState().connectCurrentOrcaProfile()
    expect(toastMock.error).toHaveBeenCalledWith('Still signed in to your current account', {
      description: refusal
    })
  })
})
