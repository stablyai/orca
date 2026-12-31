import { useCallback, useState, useSyncExternalStore } from 'react'
import { View } from 'react-native'
import { useFocusEffect, useLocalSearchParams } from 'expo-router'
import { ChevronLeft } from 'lucide-react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useForceReconnect } from '../transport/connection/host-client-hooks'
import { useOptionalHostProtocolGates } from '../components/host-connection/host-protocol-gates-context'
import { useWorkspaceExecutionHost } from '../navigation/workspace-execution-host'
import { useWorkspaceClient } from '../worktree/execution-hosts/use-workspace-client'
import { PageRouteUnavailableScreen } from '../mobile-web-shell/presentation/PageRouteUnavailableScreen'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useRouteHandoff } from '../navigation/route-handoff'
import { NavBar } from '../components/nav-bar/NavBar'
import { NavBarButton } from '../components/nav-bar/NavBarButton'
import { MobileStateView } from '../components/feedback/MobileStateView'
import { MobileOfflineState } from '../components/host-connection/MobileOfflineState'
import { groupStylesSheet } from './mobile-bot-group-styles'
import {
  useHostScreenConnection,
  useHostConnectionInputs
} from '../transport/connection/client-context-connection-metrics'
import { useHostProfile } from '../host-catalog/use-host-profile'
import { useHostDisplay } from '../host-descriptors/use-host-display'
import { useSettledMobileNativeChatInputLock } from '../session/native-chat/composer/field/use-mobile-native-chat-input-lease'
import { mobileNativeChatHostOutage } from '../session/native-chat/status/mobile-native-chat-host-outage'
import { MobileBotGroupRoom } from './MobileBotGroupRoom'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { keptHomeComputers, subscribeKeptHomeComputers } from '../home/bots/kept-home-computers'
import { useThemedStyles } from '../theme/themed-styles'
import {
  botGroupRoomClient,
  botGroupRoomKey,
  parseGroupRouteExecutionHost
} from './bot-group-room-host'
import { botGroupNavFaces } from './bot-group-nav-faces'
import { hostBotsKey } from './core/host-bots-read'
import { useListedBotGroup } from './listed-bot-group'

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
    postId?: string
    executionHost?: string | string[]
  }>()
  const routeExecutionHost = useWorkspaceExecutionHost()
  const parsedExecutionHost = parseGroupRouteExecutionHost(
    routeExecutionHost ?? params.executionHost
  )
  const invalidExecutionHost = parsedExecutionHost.kind === 'invalid'
  const executionHost =
    parsedExecutionHost.kind === 'runtime' ? parsedExecutionHost.executionHost : undefined
  const {
    client: routeClient,
    state,
    pairedHostClient,
    pairedHostState,
    workspaceServer
  } = useWorkspaceClient(params.hostId)
  const optionalGates = useOptionalHostProtocolGates()
  const desktopCapabilities =
    workspaceServer?.desktopCapabilities ?? optionalGates?.hostCapabilities ?? []
  const place = {
    pairedHostId: params.hostId,
    groupId: params.groupId,
    executionHost
  }
  const connected = routeClient !== null && state === 'connected'
  // Outside WorkspaceRoute (e.g. direct mounts), scope through botGroupRoomClient so a relayed room never hits the paired client.
  const hostClient = invalidExecutionHost
    ? null
    : workspaceServer !== undefined
      ? connected
        ? routeClient
        : null
      : botGroupRoomClient({
          paired: pairedHostClient,
          state: pairedHostState,
          place,
          desktopCapabilities
        })
  // Once open, the room outlasts an outage and Reconnect's new client, keeping its transcript as a chat does.
  const room = botGroupRoomKey(place)
  const [opened, setOpened] = useState<{ room: string; client: RpcClient } | null>(null)
  if (hostClient && (opened?.room !== room || opened.client !== hostClient)) {
    setOpened({ room, client: hostClient })
  } else if (pairedHostState === 'auth-failed' && opened) {
    // A revoked phone keeps nothing it read, as the host's cache wipe does.
    setOpened(null)
  }
  const roomClient = opened?.room === room ? (hostClient ?? opened.client) : null
  // The chat's outage line, after the same settle, so a self-healing blip never shows.
  const locked = useSettledMobileNativeChatInputLock(connected ? null : 'disconnected') !== null
  const { verdict, recovering, waiting, onReconnect } = useHostScreenConnection(
    state,
    useHostConnectionInputs(params.hostId),
    t,
    roomClient ? undefined : params.hostId,
    pairedHostState !== 'connected' ? () => void forceReconnect(params.hostId) : null
  )
  const pairedHostName = useHostDisplay(useHostProfile(params.hostId)).title
  const computerKey = hostBotsKey(params.hostId, executionHost)
  const kept = useSyncExternalStore(
    subscribeKeptHomeComputers,
    () => keptHomeComputers().get(params.hostId)?.kept ?? null
  )
  const listed = useListedBotGroup(place)
  const keptServerLabel = executionHost
    ? kept?.answers.find((entry) => entry.key === computerKey)?.serverLabel
    : undefined
  const hostName = executionHost
    ? workspaceServer?.name || keptServerLabel || pairedHostName
    : pairedHostName
  const showOutage = locked && !recovering
  const outage = showOutage
    ? mobileNativeChatHostOutage(
        {
          pairedHostState,
          pairedVerdict: verdict,
          hostName: pairedHostName,
          reconnect: () => void forceReconnect(params.hostId),
          server: workspaceServer
            ? {
                ...workspaceServer,
                name: workspaceServer.name ?? keptServerLabel
              }
            : undefined
        },
        t
      )
    : null
  if (invalidExecutionHost) {
    return <PageRouteUnavailableScreen hostId={params.hostId} reason="unreachable-server" />
  }
  if (roomClient) {
    return (
      <MobileBotGroupRoom
        key={room}
        client={roomClient}
        pairedHostClient={pairedHostClient ?? roomClient}
        connected={connected}
        waitingForHost={
          !showOutage && (state === 'connected' || waiting) && !workspaceServer?.desktopReach
        }
        outage={outage}
        place={place}
        initialThreadId={params.threadId}
        initialPostId={params.postId}
        hostName={hostName}
        visible={focused}
        listed={listed}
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
        title={listed?.group.name ?? t('bots.groups.group', 'Group')}
        {...botGroupNavFaces(listed?.faces ?? [], 0, t)}
      />
      {waiting ? (
        <MobileStateView
          loading
          title={t('common.connectingToHost', 'Connecting to your computer…')}
        />
      ) : (
        <MobileOfflineState hostName={hostName} onReconnect={onReconnect} />
      )}
    </View>
  )
}
