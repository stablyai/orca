import { useEffect, useState } from 'react'
import { useLocalSearchParams, useNavigation } from 'expo-router'
import { usePageBridgeClient } from '../transport/connection/client-context.web'
import { BRIDGE_OPEN_INTENT_ROUTE_PARAM } from '../mobile-web-shell/bridge/page-lifecycle/bridge-route-update'
import { noteUserOpen } from '../query/user-open-intent'
import { firstParam } from './route-param-reader'

/**
 * Notes `keys` as user opens when this route was pushed by a tap (`openIntent`), then clears the
 * param so a remount of the same route stays passive.
 */
export function useRouteOpenIntent(keys: readonly string[]): void {
  const client = usePageBridgeClient()
  const navigation = useNavigation<{ setParams: (params: Record<string, undefined>) => void }>()
  const search = useLocalSearchParams<Record<string, string | string[]>>()
  // Read at mount, before the screen's first query fetches.
  const [intent] = useState(() => {
    const value =
      client.getShellSession()?.route?.params?.[BRIDGE_OPEN_INTENT_ROUTE_PARAM] ||
      firstParam(search[BRIDGE_OPEN_INTENT_ROUTE_PARAM]) ||
      null
    if (value) {
      keys.forEach(noteUserOpen)
    }
    return value
  })
  useEffect(() => {
    if (intent) {
      client.clearRouteParam(BRIDGE_OPEN_INTENT_ROUTE_PARAM, intent)
      navigation.setParams({ [BRIDGE_OPEN_INTENT_ROUTE_PARAM]: undefined })
    }
  }, [client, intent, navigation])
}
