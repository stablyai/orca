// Host ⋯ › Fleet: the coordinator's hosts, pools and fleet log, with the owner's actions. Shown only
// when the host lists orchestration.fleet-dashboard.v1, which it does while its Fleet page is on.
import { useMemo } from 'react'
import { useLocalSearchParams } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useRouteHandoff } from '../navigation/route-handoff'
import { McpPageFrame } from '../mcp-servers/McpPageFrame'
import { MobileFleetView, type MobileFleetPlacement } from './MobileFleetView'

export function MobileFleetScreen() {
  const router = useRouteHandoff()
  const insets = useSafeAreaInsets()
  const {
    hostId = '',
    join: joinIntent,
    tab: tabParam
  } = useLocalSearchParams<{
    hostId: string
    join?: string
    tab?: string
  }>()
  const placement = useMemo(
    (): MobileFleetPlacement => ({
      Frame: McpPageFrame,
      onLeave: () => router.back(),
      onOpenCoordinator: (choice, tab) =>
        router.replace(`/h/${encodeURIComponent(choice.hostId)}/fleet?tab=${tab}`),
      toastInset: insets.bottom
    }),
    [insets.bottom, router]
  )
  return (
    <MobileFleetView
      hostId={hostId}
      joinIntent={joinIntent}
      initialTab={tabParam}
      placement={placement}
    />
  )
}
