// @vitest-environment happy-dom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '../../../store/index'
import type { OrcaProfileAuthStatus } from '../../../../../shared/orca-profiles/orca-profiles'
import type { MobileRelayMintFailure } from '../../../../../shared/remote-runtime/relay/mobile-relay-mint-failure'
import { MobilePairingConnectionOptions } from './MobilePairingConnectionOptions'

const signedOutFailure: MobileRelayMintFailure = {
  code: 'relay_signed_out',
  stage: 'create_pairing_relay',
  message: 'Relay pairing invite request failed'
}

function authState(state: OrcaProfileAuthStatus['state']): OrcaProfileAuthStatus {
  return {
    activeProfileId: 'local-default',
    configured: true,
    state,
    persistence: state === 'connected' ? 'encrypted' : 'none'
  }
}

function show(
  authStateName: OrcaProfileAuthStatus['state'],
  relayMintFailure: MobileRelayMintFailure | null
): void {
  const status = authState(authStateName)
  useAppStore.setState({
    orcaProfileAuthStatus: status,
    fetchOrcaProfileAuthStatus: async () => status
  })
  render(
    <MobilePairingConnectionOptions
      value="automatic"
      onChange={() => {}}
      relayMintFailed={relayMintFailure != null}
      relayMintFailure={relayMintFailure}
    />
  )
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('api', {
    mobile: {
      getRelayStatus: async () => ({ status: 'standby' }),
      onRelayStatusChanged: () => () => {}
    }
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

describe('MobilePairingConnectionOptions Relay row', () => {
  it('offers sign-in when Relay reports the account signed out, even if the cached state says connected', () => {
    show('connected', signedOutFailure)

    // A stale "connected" must not paint a status badge the account cannot back (#57642).
    expect(screen.queryByText('Available')).toBeNull()
    expect(screen.getByRole('button', { name: 'Sign in for Relay' })).toBeTruthy()
    expect(screen.getByTestId('anywhere-sign-in-panel')).toBeTruthy()
  })

  it('keeps the available Relay row when no mint failure says otherwise', async () => {
    show('connected', null)

    // The Relay status arrives from the host after the first paint.
    expect(await screen.findByText('Available')).toBeTruthy()
    expect(screen.queryByTestId('anywhere-sign-in-panel')).toBeNull()
  })

  it('offers sign-in on a profile that never had an account', () => {
    show('local', signedOutFailure)

    expect(screen.getByRole('button', { name: 'Sign in for Relay' })).toBeTruthy()
    expect(screen.getByTestId('anywhere-sign-in-panel')).toBeTruthy()
  })
})
