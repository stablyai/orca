import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState
} from 'react'
import { isRecoverableRemoteRuntimeConnectionError } from '../../../src/shared/remote-runtime/remote-runtime-client-error-classification'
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
import { Alert, StyleSheet, View } from 'react-native'
import { useAppActive } from '../hooks/use-now'
import { useRouteShown } from '../navigation/route-shown'
import { botLinkUnreachableLine } from '../bots/links/bot-link-copy'
import { translate } from '../i18n/mobile-i18n'
import { getUiIntlLocale } from '../i18n/ui-intl-locale'
import { MobileStateView } from '../components/feedback/MobileStateView'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useAccessibilityAnnouncer } from '../platform/accessibility/accessibility-announcer'
import { stylesSheet } from './mobile-session-styles'
import { useThemedStyles } from '../theme/themed-styles'
import { BRIDGE_OPEN_INTENT_ROUTE_PARAM } from '../mobile-web-shell/bridge/page-lifecycle/bridge-route-update'
import { useSessionRouteRequest } from './use-session-route-request'
import { SessionShellRequestScope } from './session-shell-request'
import { BotHomeEntry, type BotHomeRead } from './bot-home-entry'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { sessionWorktreeRecordRead } from '../worktree/catalog/session-worktree-record-operations'

// Keep the screen importable by the page; native route modules mount the shell.
export function MobileSessionRouteScreen() {
  return (
    <SessionShellRequestScope>
      <SessionArrival />
    </SessionShellRequestScope>
  )
}

function SessionArrival() {
  const params = useLocalSearchParams<{
    hostId?: string | string[]
    worktreeId?: string | string[]
  }>()
  const worktreeId = firstParam(params.worktreeId)
  const [admitted, admit] = useState<string>()
  const request = useSessionRouteRequest(
    'expectedBotRuntimeId',
    BRIDGE_OPEN_INTENT_ROUTE_PARAM,
    'paneIntent',
    admitted
  )
  const [initial] = useState(request)
  const refusedRequest = useRef<typeof request>(null)
  const expected = request?.value
  const [entered, setEntered] = useState(!expected)
  const gates = useOptionalHostProtocolGates()
  const source = expected && admitted !== request.guard ? gates?.runtimeSource : null
  const [attempt, recheck] = useReducer((value: number) => value + 1, 0)
  const [answer, setAnswer] = useState<{
    client: RpcClient
    epoch: string
    intent: string
    ok: boolean
    retry?: number
    read?: BotHomeRead
  }>()
  const intent = request?.guard
  const sourceId = request?.sourceId
  const shown = useRouteShown()
  const reportRefusal = useEffectEvent(() => {
    if (shown) {
      Alert.alert(botLinkUnreachableLine(translate, [], getUiIntlLocale()))
    }
  })
  useEffect(() => {
    if (!source || !expected || !intent || request === refusedRequest.current) {
      return
    }
    let alive = true
    const epoch = hostConnectionEpoch(source)
    const finish = (ok: boolean, read?: BotHomeRead, retry?: number) => {
      if (!alive) {
        return
      }
      if (epoch !== hostConnectionEpoch(source)) {
        recheck()
        return
      }
      setAnswer({ client: source, epoch, intent, ok, read, retry })
    }
    const verify = (status: HostStatusReply | null) => {
      if (status?.runtimeId !== expected || entered || epoch !== hostConnectionEpoch(source)) {
        if (
          alive &&
          entered &&
          status?.runtimeId !== expected &&
          epoch === hostConnectionEpoch(source)
        ) {
          refusedRequest.current = request
          reportRefusal()
        }
        finish(status?.runtimeId === expected)
        return
      }
      // The server can restart behind the relay even after a successful status read.
      void sessionWorktreeRecordRead
        .request(
          source,
          { worktree: `id:${worktreeId}` },
          {
            failWhenDisconnected: true,
            ...(sourceId
              ? { envelope: { expectedRuntimeSource: { sourceId, runtimeId: expected } } }
              : {})
          }
        )
        .then(
          (response) => {
            if (
              !response.ok &&
              !response._meta?.runtimeId &&
              isRecoverableRemoteRuntimeConnectionError(response.error)
            ) {
              finish(false, undefined, attempt)
              return
            }
            const refused =
              !response.ok &&
              (response.error?.code === 'runtime_source_mismatch' ||
                response.error?.code === 'runtime_source_unverifiable')
            finish(!refused && response._meta?.runtimeId === expected, {
              client: source,
              worktreeId,
              response
            })
          },
          () => finish(false, undefined, attempt)
        )
    }
    let status = readRuntimeStatusProbe(source)
    if (source.getShellHostStatus) {
      const landed = connectionHostStatus(source)
      status = landed?.readAt === undefined ? undefined : landed.status
    }
    let stop: (() => void) | undefined
    if (request !== initial || status === undefined) {
      stop = startRuntimeStatusProbe(source, verify, () => finish(false))
    } else {
      verify(status)
    }
    return () => {
      alive = false
      stop?.()
    }
  }, [attempt, entered, expected, initial, intent, request, source, sourceId, worktreeId])
  const current = source && answer?.client === source && answer.intent === intent ? answer : null
  const stale = current && current.epoch !== hostConnectionEpoch(current.client)
  const allowed = !stale && current?.ok
  useLayoutEffect(() => {
    if (stale) {
      setAnswer(undefined)
      recheck()
    } else if (!expected || allowed) {
      setEntered(true)
      admit(intent)
      setAnswer(undefined)
    }
  }, [allowed, expected, intent, stale])
  const entry = useMemo(
    () => (allowed ? { intent, read: current?.read } : admitted ? { intent: admitted } : null),
    [admitted, allowed, current, intent]
  )
  if (!entered && expected && !allowed) {
    return !gates || source === null || current?.ok === false ? (
      <>
        {current?.retry === attempt && <RetryBotHomeRead attempt={attempt} recheck={recheck} />}
        <PageRouteUnavailableScreen
          hostId={firstParam(params.hostId)}
          reason="unreachable-server"
        />
      </>
    ) : (
      <OpeningSession />
    )
  }
  return (
    <BotHomeEntry.Provider value={entry}>
      <MobileSessionRouteContent />
    </BotHomeEntry.Provider>
  )
}

// A path switch can reject worktree.show without changing the connection epoch.
function RetryBotHomeRead({ attempt, recheck }: { attempt: number; recheck: () => void }) {
  const active = useAppActive()
  const shown = useRouteShown()
  useEffect(() => {
    if (!active || !shown) {
      return
    }
    const timer = setTimeout(recheck, Math.min(1000 * 2 ** attempt, 15000))
    return () => clearTimeout(timer)
  }, [active, attempt, recheck, shown])
  return null
}

function OpeningSession() {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  return (
    <View style={styles.container}>
      <MobileStateView
        loading
        title={t('session.routeScreen.openingWorkspace', 'Opening workspace')}
      />
    </View>
  )
}

function MobileSessionRouteContent() {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const controller = useMobileSessionController()
  const announce = useAccessibilityAnnouncer()
  const { coverBot, announceBotWait } = controller.bot
  // Readiness stays true on refocus so returning from Settings preserves mounted panes.
  const ready =
    controller.preferenceFocus.terminalPreferencesReady &&
    controller.lifecycle.accessoryPreferencesReady &&
    controller.nativeChat.nativeChatController.sessionViewReady
  const slow = coverBot === 'slow'
  const message =
    coverBot === 'failed'
      ? t('bots.items.open.failed', 'Couldn’t open this item.')
      : slow
        ? t('common.waitingForHost', 'Waiting for host…')
        : null
  useEffect(() => {
    if (message && announceBotWait) {
      void announce(message)
    }
  }, [announce, message, announceBotWait])
  return (
    <>
      {ready ? <MobileSessionSurface controller={controller} /> : null}
      {!ready || coverBot ? (
        <View
          style={ready ? [styles.container, StyleSheet.absoluteFill] : styles.container}
          accessibilityLiveRegion={coverBot ? 'polite' : undefined}
          aria-busy={coverBot === true || (slow && !announceBotWait)}
        >
          <MobileStateView
            loading={!message}
            title={
              message ??
              (controller.route.itemOnly
                ? t('session.routeScreen.openingItem', 'Opening item')
                : t('session.routeScreen.openingWorkspace', 'Opening workspace'))
            }
            action={
              message
                ? {
                    label: t('common.back', 'Back'),
                    onPress: () => controller.markdownActions.requestLeaveSession()
                  }
                : null
            }
          />
        </View>
      ) : null}
    </>
  )
}
