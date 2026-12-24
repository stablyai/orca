import { useEffect, useReducer, useState } from 'react'
import {
  readRuntimeStatusProbe,
  startRuntimeStatusProbe
} from '../transport/connection/runtime-status-probe'
import type { HostStatusReply } from '../transport/hosts/host-status-reply-schema'
import { connectionHostStatus, hostConnectionEpoch } from '../query/host-status-query'
import { useLocalSearchParams } from 'expo-router'
import { firstParam } from '../navigation/route-param-reader'
import { useOptionalHostProtocolGates } from '../components/host-connection/host-protocol-gates-context'
import { PageRouteUnavailableScreen } from '../mobile-web-shell/presentation/PageRouteUnavailableScreen'
import { MobileSessionSurface } from './MobileSessionSurface'
import { useMobileSessionController } from './use-mobile-session-controller'
import { StyleSheet, View } from 'react-native'
import { MobileStateView } from '../components/feedback/MobileStateView'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { stylesSheet } from './mobile-session-styles'
import { useThemedStyles } from '../theme/themed-styles'
import { BRIDGE_OPEN_INTENT_ROUTE_PARAM } from '../mobile-web-shell/bridge/page-lifecycle/bridge-route-update'
import { useSessionRouteRequest } from './use-session-route-request'
import { SessionShellRequestScope } from './session-shell-request'

// Keep the screen importable by the page; native route modules mount the shell.
export function MobileSessionRouteScreen() {
  return (
    <SessionShellRequestScope>
      <SessionArrival />
    </SessionShellRequestScope>
  )
}

function SessionArrival() {
  const params = useLocalSearchParams<{ hostId?: string | string[] }>()
  const request = useSessionRouteRequest('expectedBotRuntimeId', BRIDGE_OPEN_INTENT_ROUTE_PARAM)
  const [initial] = useState(request)
  const expected = request?.value
  const gates = useOptionalHostProtocolGates()
  const [entered, setEntered] = useState<boolean | null>(expected ? null : true)
  const source = entered === true ? null : gates?.runtimeSource
  const [attempt, recheck] = useReducer((value: number) => value + 1, 0)
  useEffect(() => {
    if (!expected) {
      setEntered(true)
      return
    }
    if (!source) {
      return
    }
    const epoch = hostConnectionEpoch(source)
    const verify = (status: HostStatusReply | null) => {
      if (epoch !== hostConnectionEpoch(source)) {
        recheck()
        return
      }
      setEntered(status?.runtimeId === expected)
    }
    // A shell init can pair the previous runtime’s status with a fresh connection.
    let status = readRuntimeStatusProbe(source)
    if (source.getShellHostStatus) {
      const landed = connectionHostStatus(source)
      status = landed?.readAt === undefined ? undefined : landed.status
    }
    if (request !== initial || status === undefined) {
      return startRuntimeStatusProbe(source, verify, () => setEntered(false))
    }
    verify(status)
  }, [attempt, expected, initial, request, source])
  // A later link to this same screen only switches panes. Keep the workspace mounted.
  if (entered !== true && expected) {
    return !gates || source === null || entered === false ? (
      <PageRouteUnavailableScreen hostId={firstParam(params.hostId)} reason="unreachable-server" />
    ) : (
      <OpeningSession />
    )
  }
  return <MobileSessionRouteContent />
}

function OpeningSession({ itemOnly = false }: { itemOnly?: boolean }) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  return (
    <View style={styles.container}>
      <MobileStateView
        loading
        title={
          itemOnly
            ? t('session.routeScreen.openingItem', 'Opening item')
            : t('session.routeScreen.openingWorkspace', 'Opening workspace')
        }
      />
    </View>
  )
}

function MobileSessionRouteContent() {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const controller = useMobileSessionController()
  // Readiness stays true on refocus so returning from Settings preserves mounted panes.
  if (
    !controller.terminalPreferencesReady ||
    !controller.accessoryPreferencesReady ||
    !controller.nativeChatController.sessionViewReady
  ) {
    return <OpeningSession itemOnly={controller.itemOnly} />
  }
  return (
    <>
      <MobileSessionSurface controller={controller} />
      {/* Opened only for an item, the bot's chat stays under a loading screen until the item covers it. */}
      {controller.coverBot ? (
        <View style={[styles.container, StyleSheet.absoluteFill]}>
          <MobileStateView loading title={t('session.routeScreen.openingItem', 'Opening item')} />
        </View>
      ) : null}
    </>
  )
}
