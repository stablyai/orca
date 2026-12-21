import { useMemo } from 'react'
import { useLocalSearchParams } from 'expo-router'
import { firstParam } from '../../navigation/route-param-reader'
import type { BridgeInitRoute } from '../bridge/protocol/bridge-init-route'

export function usePeerBoundPageRoute(route: BridgeInitRoute, hostId: string): BridgeInitRoute {
  const params = useLocalSearchParams<{
    hostId?: string | string[]
    expectedPeerFingerprint?: string | string[]
    executionHost?: string | string[]
  }>()
  const fingerprint = firstParam(params.expectedPeerFingerprint)
  const nativeHost = firstParam(params.hostId)
  const executionHost = firstParam(params.executionHost)
  return useMemo(
    () =>
      fingerprint &&
      nativeHost === hostId &&
      route.params?.executionHost === executionHost &&
      !route.params?.expectedPeerFingerprint
        ? { ...route, params: { ...route.params, expectedPeerFingerprint: fingerprint } }
        : route,
    [route, fingerprint, nativeHost, hostId, executionHost]
  )
}
