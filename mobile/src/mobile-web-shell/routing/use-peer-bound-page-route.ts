import { useMemo } from 'react'
import { useLocalSearchParams } from 'expo-router'
import { peerBoundPageRoute } from './peer-bound-page-route'
import type { BridgeInitRoute } from '../bridge/protocol/bridge-init-route'

export function usePeerBoundPageRoute(route: BridgeInitRoute, hostId: string): BridgeInitRoute {
  const {
    hostId: nativeHost,
    executionHost,
    expectedPeerFingerprint
  } = useLocalSearchParams<{
    hostId?: string | string[]
    expectedPeerFingerprint?: string | string[]
    executionHost?: string | string[]
  }>()
  return useMemo(
    () =>
      peerBoundPageRoute(route, hostId, {
        hostId: nativeHost,
        executionHost,
        expectedPeerFingerprint
      }),
    [route, hostId, nativeHost, executionHost, expectedPeerFingerprint]
  )
}
