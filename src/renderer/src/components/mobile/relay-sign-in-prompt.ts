import type { OrcaProfileAuthState } from '../../../../shared/orca-profiles/orca-profiles'
import type { MobileRelayMintFailure } from '../../../../shared/remote-runtime/relay/mobile-relay-mint-failure'

/**
 * Which sign-in prompt a Relay failure needs: 'expired' only when this profile had a session that
 * lapsed; 'sign-in' when Relay is signed out on a profile that never connected an Orca account, so
 * nothing is said to have expired (#57642).
 */
export function relaySignInPrompt(
  authState: OrcaProfileAuthState | undefined,
  failureCode: MobileRelayMintFailure['code']
): 'expired' | 'sign-in' | null {
  if (authState === 'reconnect-required') {
    return 'expired'
  }
  if (failureCode !== 'relay_signed_out') {
    return null
  }
  return authState === 'connected' ? 'expired' : 'sign-in'
}
