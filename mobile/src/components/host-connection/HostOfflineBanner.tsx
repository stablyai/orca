import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { CloudOff } from 'lucide-react-native'
import { useMobileTranslation, useMobileUiLocale } from '../../i18n/use-mobile-translation'
import { LoadingSpinner } from '../feedback/LoadingSpinner'
import { LIST_ROW_PADDING } from '../list/ListGroup'
import { Presence } from '../motion/AutoHeight'
import { pressedStyle, spacing, typography } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { useRouteHandoff } from '../../navigation/route-handoff'
import { useClientState } from '../../query/host-mutation'
import { useCalmConnectionState } from '../../transport/connection/calm-connection-state'
import { redialClient } from '../../transport/connection/connection-retry-action'
import { formatOfflineAsOfTime } from './offline-as-of-time'
import { onceFingerLifts } from '../../platform/finger-lift'
import { useRedial } from './use-redial'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { ConnectionState } from '../../transport/connection/connection-state'

type HostOfflineState = {
  offline: boolean
  /** The computer refused this phone's pairing, so pairing again is the way back, not a redial. */
  refused: boolean
  /** When the shown data was read from the host. */
  asOf: number | null
  /** Null while only a server behind a connected computer is out: the phone has nothing to redial. */
  retry: (() => void) | null
}

/** The banner's state for a screen that shows data, or null while it should stay hidden. */
export function useHostOfflineBanner({
  client,
  connState,
  lastConnectedAt,
  outage,
  hasData,
  asOf,
  live = false
}: {
  client: RpcClient | null
  connState: ConnectionState
  lastConnectedAt: number | null
  /** The screen's verdict that the host can't be reached; the client keeps redialing either way. */
  outage: boolean
  hasData: boolean
  /** When the shown data was read from the host, which may be an earlier launch's; null when not known. */
  asOf: number | null
  /** The host keeps what this document read current, so it is as of the drop rather than its read. */
  live?: boolean
}): HostOfflineState | null {
  const state = useCalmConnectionState(connState, lastConnectedAt)
  const link = useClientState(client)
  const [mountedAt] = useState(Date.now)
  const [droppedAt, setDroppedAt] = useState<number | null>(null)
  useEffect(() => {
    let previous = client?.getState()
    return client?.onStateChange((next) => {
      if (next === 'connected') {
        setDroppedAt(null)
      } else if (previous === 'connected') {
        setDroppedAt(Date.now())
      }
      previous = next
    })
  }, [client])
  // A first connect that failed is as sure as a verdict; a resume or a brief drop reads as disconnected too.
  const unreachable =
    outage || (client !== null && connState === 'disconnected' && lastConnectedAt === null)
  const refused = connState === 'auth-failed'
  // Before a first connect, such as a relaunch over stored rows, the header's refresh line covers
  // connecting and the banner waits until the host is judged unreachable.
  const show =
    hasData &&
    // An outage the screen is sure of doesn't wait.
    (state !== 'connected' || (unreachable && connState !== 'connected')) &&
    (lastConnectedAt !== null || unreachable || refused)
  if (!show) {
    return null
  }
  return {
    offline: unreachable || refused || state === 'disconnected',
    refused,
    // Data from an earlier launch was current only until it was read.
    asOf: live && (asOf === null || asOf >= mountedAt) ? (droppedAt ?? asOf) : asOf,
    retry: client && link !== 'connected' ? () => redialClient(client) : null
  }
}

/**
 * A quiet line at the top of a screen that still shows data while its computer is unreachable, as on the desktop.
 * Offline offers Retry, or Re-pair after a refusal; otherwise it is still redialing. An empty screen says it in its body instead.
 * Keep it mounted and pass null to hide it: it slides open and closed by itself.
 */
export function HostOfflineBanner({
  hostName,
  state,
  resizesOnce = false
}: {
  hostName: string
  state: HostOfflineState | null
  /** Over a long file or diff, which repaints on every frame its height moves: the line only fades. */
  resizesOnce?: boolean
}) {
  // It pushes the list down as it opens and closes, so it waits for a finger that rests there.
  const [open, setOpen] = useState(state !== null)
  const asked = state !== null
  useEffect(() => onceFingerLifts(() => setOpen(asked)), [asked])
  const last = useRef(state)
  useLayoutEffect(() => {
    last.current = state ?? last.current
  })
  const shown = open ? (state ?? last.current) : null
  return (
    <Presence animateHeight={!resizesOnce}>
      {shown ? <OfflineLine hostName={hostName} {...shown} /> : null}
    </Presence>
  )
}

function OfflineLine({
  hostName,
  asOf,
  refused,
  retry,
  ...state
}: HostOfflineState & { hostName: string }) {
  const router = useRouteHandoff()
  const { redialing, redial } = useRedial(retry)
  const offline = state.offline && !redialing
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const locale = useMobileUiLocale()
  return (
    <View style={styles.line} accessibilityLiveRegion="polite">
      {offline ? (
        <CloudOff size={14} color={colors.textMuted} />
      ) : (
        <LoadingSpinner size={14} color={colors.textMuted} />
      )}
      <View style={styles.text}>
        <Text style={styles.title} numberOfLines={1}>
          {refused
            ? t('worktree.hostWorkspaceListStates.pairingRefused', 'Pairing was refused')
            : offline
              ? t('components.hostOfflineBanner.offline', 'Can’t reach {{host}}', {
                  host: hostName
                })
              : t('components.hostOfflineBanner.reconnecting', 'Reconnecting to {{host}}…', {
                  host: hostName
                })}
        </Text>
        {asOf !== null ? (
          <Text style={styles.detail} numberOfLines={1}>
            {t('components.hostOfflineBanner.asOf', 'As of {{time}}', {
              time: formatOfflineAsOfTime(asOf, t, locale)
            })}
          </Text>
        ) : null}
      </View>
      {offline && (refused || retry) ? (
        <Pressable
          style={({ pressed }) => [styles.retry, pressed && pressedStyle]}
          onPress={refused ? () => router.push('/pair-scan') : redial}
          accessibilityRole="button"
        >
          <Text style={styles.retryText}>
            {refused
              ? t('components.authFailedBannerActions.repair', 'Re-pair')
              : t('common.retry', 'Retry')}
          </Text>
        </Pressable>
      ) : null}
    </View>
  )
}

// The text keeps Retry's height so the line doesn't jump when Retry comes and goes.
const LINE_CONTENT_HEIGHT = 32

const stylesSheet = themedStyleSheet((colors) => ({
  line: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingLeft: LIST_ROW_PADDING,
    // Retry's own inset brings its label to the rows' trailing edge.
    paddingRight: LIST_ROW_PADDING - spacing.xs,
    paddingVertical: spacing.sm
  },
  text: {
    flex: 1,
    minWidth: 0,
    minHeight: LINE_CONTENT_HEIGHT,
    justifyContent: 'center'
  },
  title: {
    fontSize: 13,
    color: colors.textSecondary
  },
  detail: {
    fontSize: typography.metaSize,
    color: colors.textMuted
  },
  // The line's full height, as a finger needs it.
  retry: {
    minHeight: LINE_CONTENT_HEIGHT + 2 * spacing.sm,
    marginVertical: -spacing.sm,
    justifyContent: 'center',
    paddingHorizontal: spacing.xs
  },
  retryText: {
    fontSize: 13,
    fontWeight: '500',
    color: colors.accentBlue
  }
}))
