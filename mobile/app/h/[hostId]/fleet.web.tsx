import { useLocalSearchParams } from 'expo-router'
import { MobileFleetScreen } from '../../../src/fleet/MobileFleetScreen'
import { MobileHostUsageScreen } from '../../../src/fleet/MobileHostUsageScreen'
import { HOST_USAGE_VIEW_PARAM } from '../../../src/fleet/host-usage-route'
import { firstParam } from '../../../src/navigation/route-param-reader'

// Render screen directly: native sibling imports a shell module that throws in browsers, and manifest imports every route.
// One computer's usage shares this route: it is the Fleet's code, and a new route would cost the shell assets it cannot load.
export default function MobileFleetRoute() {
  const params = useLocalSearchParams<{ view?: string | string[] }>()
  return firstParam(params.view) === HOST_USAGE_VIEW_PARAM ? (
    <MobileHostUsageScreen />
  ) : (
    <MobileFleetScreen />
  )
}
