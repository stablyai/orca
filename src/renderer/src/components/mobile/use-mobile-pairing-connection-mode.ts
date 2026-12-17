import { useState } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { canUseMobileRelay } from '../../../../shared/mobile-relay-availability'
import { useTopoTeamFeatureBlocked } from '@/lib/topo-team-policy'
import { TOPO_CLOUD_TEAM_POLICY_FLAGS } from '../../../../shared/topo-profiles/topo-cloud-team-policy'
import {
  nextMobilePairingConnectionMode,
  resolveMobilePairingConnectionMode,
  type MobilePairingConnectionMode
} from '../../../../shared/remote-runtime/pairing/mobile-pairing-connection-mode'

/** Resolve persisted mode and sign-in consistently across MobilePage and MobilePane. */
export function useMobilePairingConnectionMode(): [
  MobilePairingConnectionMode,
  React.Dispatch<React.SetStateAction<MobilePairingConnectionMode>>
] {
  const savedConnectionMode = useAppStoreKey(
    'settings',
    (settings) => settings?.mobilePairingConnectionMode
  )
  const signedIn = useAppStoreKey('topoProfileAuthStatus', (topoProfileAuthStatus) =>
    canUseMobileRelay(topoProfileAuthStatus)
  )
  const relayBlocked = useTopoTeamFeatureBlocked(TOPO_CLOUD_TEAM_POLICY_FLAGS.mobileRelay)
  const [connectionMode, setConnectionMode] = useState<MobilePairingConnectionMode>(() =>
    resolveMobilePairingConnectionMode(savedConnectionMode, { signedIn })
  )
  const [resolvedFrom, setResolvedFrom] = useState({ savedConnectionMode, signedIn })
  if (
    resolvedFrom.savedConnectionMode !== savedConnectionMode ||
    resolvedFrom.signedIn !== signedIn
  ) {
    const previousSaved = resolvedFrom.savedConnectionMode
    setResolvedFrom({ savedConnectionMode, signedIn })
    setConnectionMode((current) =>
      nextMobilePairingConnectionMode({
        current,
        previousSaved,
        saved: savedConnectionMode,
        signedIn
      })
    )
  }
  return [relayBlocked ? 'local-only' : connectionMode, setConnectionMode]
}
