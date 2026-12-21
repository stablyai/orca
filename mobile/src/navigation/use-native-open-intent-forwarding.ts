import { useCallback } from 'react'
import { useLocalSearchParams, useRouter } from 'expo-router'
import {
  BRIDGE_OPEN_INTENT_ROUTE_PARAM,
  type BridgeClearableRouteParam
} from '../mobile-web-shell/bridge/page-lifecycle/bridge-route-update'
import { firstParam } from './route-param-reader'

/**
 * A native screen hosting a page forwards the tap's `openIntent` to it, so that page's first read
 * may wake (E9). The page clears it once applied; clearing never changes the shell's identity.
 */
export function useNativeOpenIntentForwarding(): {
  openIntentParams: Record<string, string>
  onRouteParamClear: (param: BridgeClearableRouteParam, value: string) => void
} {
  const router = useRouter()
  const params = useLocalSearchParams<{ openIntent?: string | string[] }>()
  const openIntent = firstParam(params[BRIDGE_OPEN_INTENT_ROUTE_PARAM])
  const onRouteParamClear = useCallback(
    (param: BridgeClearableRouteParam, value: string) => {
      // A newer tap's value survives the clear of an older one.
      if (param === BRIDGE_OPEN_INTENT_ROUTE_PARAM && value !== '' && value === openIntent) {
        router.setParams({ [BRIDGE_OPEN_INTENT_ROUTE_PARAM]: '' })
      }
    },
    [openIntent, router]
  )
  return {
    openIntentParams: openIntent ? { [BRIDGE_OPEN_INTENT_ROUTE_PARAM]: openIntent } : {},
    onRouteParamClear
  }
}
