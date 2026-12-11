import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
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
import {
  MobileLoadErrorState,
  MobileOfflineState,
  MobileStateView
} from '../components/feedback/MobileStateView'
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
import {
  botGroupRoomClient,
  botGroupRoomKey,
  parseGroupRouteExecutionHost
} from './bot-group-room-host'
import { botGroupMainThreadId } from '../../../src/shared/bots/bot-group'
import { groupRead } from './bot-group-operations'
import { hostBotsKey } from './host-bots-read'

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
  const connectionInputs = useHostConnectionInputs(params.hostId)
  const pairedHostName = useHostDisplay(useHostProfile(params.hostId)).title
  const computerKey = hostBotsKey(params.hostId, executionHost)
  const kept = useSyncExternalStore(
    subscribeKeptHomeComputers,
    () => keptHomeComputers().get(params.hostId)?.kept ?? null
  )
  const keptGroup = kept?.groupsByKey[computerKey]?.find((group) => group.id === params.groupId)
  // Resolve the initial room before mounting the composer so a late kept-group load never switches rooms under a draft.
  const knownInitialThread =
    params.threadId !== undefined ? { room, threadId: params.threadId } : null
  const [resolvedInitial, setResolvedInitial] = useState<{
    room: string
    threadId: string | undefined
  } | null>(() => knownInitialThread)
  const [resolutionError, setResolutionError] = useState<unknown>(null)
  const [resolutionAttempt, setResolutionAttempt] = useState(0)
  if (pairedHostState === 'auth-failed') {
    if (resolvedInitial) {
      setResolvedInitial(null)
    }
  } else if (resolvedInitial?.room !== room && knownInitialThread !== null) {
    setResolvedInitial(knownInitialThread)
  }
  const initialRoom =
    pairedHostState === 'auth-failed'
      ? null
      : resolvedInitial?.room === room
        ? resolvedInitial
        : knownInitialThread
  useEffect(() => {
    if (!roomClient || initialRoom !== null || !connected) {
      return
    }
    let cancelled = false
    setResolutionError(null)
    void groupRead
      .request(roomClient, { groupId: params.groupId }, { failWhenDisconnected: true })
      .then((reply) => {
        if (cancelled) {
          return
        }
        const { group } = groupRead.interpret(reply)
        setResolvedInitial((current) =>
          current?.room === room ? current : { room, threadId: botGroupMainThreadId(group) }
        )
      })
      // A failed read is not a confirmed original room; offer retry while connected.
      .catch((error) => {
        if (!cancelled) {
          setResolutionError(error)
        }
      })
    return () => {
      cancelled = true
    }
  }, [roomClient, initialRoom, params.groupId, room, connected, resolutionAttempt])
  const keptName = keptGroup?.name
  const keptServerLabel = executionHost
    ? kept?.answers.find((entry) => entry.key === computerKey)?.serverLabel
    : undefined
  const hostName = executionHost
    ? workspaceServer?.name || keptServerLabel || pairedHostName
    : pairedHostName
  const outage = locked
    ? mobileNativeChatHostOutage(
        {
          pairedHostState,
          pairedVerdict: classifyConnection({ state: pairedHostState, ...connectionInputs }, t),
          hostName: pairedHostName,
          reconnect: forceReconnect ? () => void forceReconnect(params.hostId) : null,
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
  if (roomClient && initialRoom) {
    return (
      <MobileBotGroupRoom
        key={room}
        client={roomClient}
        pairedHostClient={pairedHostClient ?? roomClient}
        connected={connected}
        outage={outage}
        place={place}
        initialThreadId={initialRoom.threadId}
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
      {connected && roomClient ? (
        resolutionError !== null ? (
          <MobileLoadErrorState
            error={resolutionError}
            onRetry={() => {
              setResolutionError(null)
              setResolutionAttempt((attempt) => attempt + 1)
            }}
          />
        ) : (
          <MobileStateView loading title={t('common.loading', 'Loading…')} />
        )
      ) : state === 'connecting' || state === 'handshaking' ? (
        <MobileStateView loading title={t('common.connectingToHost', 'Connecting to host…')} />
      ) : (
        <MobileOfflineState
          hostName={hostName}
          onReconnect={
            pairedHostState !== 'connected' && forceReconnect
              ? () => void forceReconnect(params.hostId)
              : null
          }
        />
      )}
    </View>
  )
}
