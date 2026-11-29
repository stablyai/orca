import { useCallback, useState, useSyncExternalStore } from 'react'
import { View } from 'react-native'
import { useFocusEffect, useLocalSearchParams } from 'expo-router'
import { ChevronLeft } from 'lucide-react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useForceReconnect, useHostClient } from '../transport/connection/host-client-hooks'
import { readWorkspaceRouteExecutionHost } from '../navigation/route-param-reader'
import { useOptionalHostProtocolGates } from '../components/host-connection/host-protocol-gates-context'
import { botGroupRoomClient, botGroupRoomKey } from './bot-group-room-host'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useRouteHandoff } from '../navigation/route-handoff'
import { NavBar } from '../components/nav-bar/NavBar'
import { NavBarButton } from '../components/nav-bar/NavBarButton'
import { MobileOfflineState, MobileStateView } from '../components/feedback/MobileStateView'
import { groupStylesSheet } from './mobile-bot-group-styles'
import { useHostConnectionInputs } from '../transport/connection/client-context-connection-metrics'
import { classifyConnection } from '../transport/connection/connection-health'
import { useHostProfile } from '../host-catalog/use-host-profile'
import { useHostDisplay } from '../host-descriptors/use-host-display'
import { useSettledMobileNativeChatInputLock } from '../session/native-chat/composer/field/use-mobile-native-chat-input-lease'
import { mobileNativeChatHostOutage } from '../session/native-chat/status/mobile-native-chat-host-outage'
import { MobileBotGroupRoom } from './MobileBotGroupRoom'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { keptHomeComputers, subscribeKeptHomeComputers } from '../home/bots/kept-home-computers'
import { useThemedStyles } from '../theme/themed-styles'

export function MobileBotGroupChat() {
  const styles = useThemedStyles(groupStylesSheet)
  const [focused, setFocused] = useState(false)
  useFocusEffect(
    useCallback(() => {
      setFocused(true)
      return () => setFocused(false)
    }, [])
  )
  const t = useMobileTranslation()
  const router = useRouteHandoff()
  const insets = useSafeAreaInsets()
  const forceReconnect = useForceReconnect()
  const params = useLocalSearchParams<{
    hostId: string
    groupId: string
    threadId?: string
    executionHost?: string | string[]
  }>()
  const { client, state } = useHostClient(params.hostId)
  const connected = client !== null && state === 'connected'
  // A server's room runs on that server: `hostId` stays the paired connection that reaches it, as
  // every workspace route's, and this room reads and writes through a client scoped to it.
  const place = {
    pairedHostId: params.hostId,
    groupId: params.groupId,
    executionHost: readWorkspaceRouteExecutionHost(params.executionHost)
  }
  const desktopCapabilities = useOptionalHostProtocolGates()?.hostCapabilities ?? []
  const hostClient = botGroupRoomClient({ paired: client, state, place, desktopCapabilities })
  // Once open, the room outlasts an outage and Reconnect's new client, keeping its transcript as a chat does.
  const room = botGroupRoomKey(place)
  const [opened, setOpened] = useState<{ room: string; client: RpcClient } | null>(null)
  if (hostClient && (opened?.room !== room || opened.client !== hostClient)) {
    setOpened({ room, client: hostClient })
  } else if (state === 'auth-failed' && opened) {
    // A revoked phone keeps nothing it read, as the host's cache wipe does.
    setOpened(null)
  }
  const roomClient = opened?.room === room ? (hostClient ?? opened.client) : null
  // The chat's outage line, after the same settle, so a self-healing blip never shows.
  const locked = useSettledMobileNativeChatInputLock(connected ? null : 'disconnected') !== null
  const connectionInputs = useHostConnectionInputs(params.hostId)
  const hostName = useHostDisplay(useHostProfile(params.hostId)).title
  const outage = locked
    ? mobileNativeChatHostOutage(
        {
          pairedHostState: state,
          pairedVerdict: classifyConnection({ state, ...connectionInputs }, t),
          hostName,
          reconnect: forceReconnect ? () => void forceReconnect(params.hostId) : null
        },
        t
      )
    : null
  const keptName = useSyncExternalStore(
    subscribeKeptHomeComputers,
    () =>
      keptHomeComputers()
        .get(params.hostId)
        ?.kept?.groups.find((group) => group.id === params.groupId)?.name
  )
  if (roomClient) {
    return (
      <MobileBotGroupRoom
        key={room}
        client={roomClient}
        connected={connected}
        outage={outage}
        groupId={params.groupId}
        initialThreadId={params.threadId}
        hostId={params.hostId}
        hostName={hostName}
        visible={focused}
      />
    )
  }
  return (
    <View style={[styles.screen, { paddingTop: insets.top, paddingBottom: insets.bottom }]}>
      <NavBar
        leading={
          <NavBarButton
            icon={ChevronLeft}
            accessibilityLabel={t('bots.groups.back', 'Back')}
            onPress={() => router.back()}
          />
        }
        title={keptName ?? t('bots.groups.group', 'Group')}
      />
      {state === 'connecting' || state === 'handshaking' ? (
        <MobileStateView loading title={t('common.connectingToHost', 'Connecting to host…')} />
      ) : (
        <MobileOfflineState
          onReconnect={forceReconnect ? () => void forceReconnect(params.hostId) : null}
        />
      )}
    </View>
  )
}
