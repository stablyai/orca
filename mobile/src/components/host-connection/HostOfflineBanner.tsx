import { useEffect, useState } from 'react'
import { CloudOff } from 'lucide-react-native'
import { useMobileTranslation, useMobileUiLocale } from '../../i18n/use-mobile-translation'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { Text } from '../../ui/components/Text'
import { Icon } from '../../ui/icon'
import { MotionSurface, Pressable, View } from '../../ui/primitives'
import { pressScaleStyle } from '../../ui/press'
import { useUiColors } from '../../ui/theme/use-ui-colors'
import { LoadingSpinner } from '../feedback/LoadingSpinner'
import { useCalmConnectionState } from '../../transport/connection/calm-connection-state'
import { formatOfflineAsOfTime } from './offline-as-of-time'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { ConnectionState } from '../../transport/connection/connection-state'

/** The banner's state for a screen that shows data, or null while it should stay hidden. */
export function useHostOfflineBanner({
  client,
  connState,
  lastConnectedAt,
  outage,
  forceReconnect,
  hasData,
  asOf
}: {
  client: RpcClient | null
  connState: ConnectionState
  lastConnectedAt: number | null
  /** The screen's verdict that the host can't be reached; the client keeps redialing either way. */
  outage: boolean
  /** Rebuilds the connection where this document owns it; a page in the app shell can only nudge it. */
  forceReconnect: (() => void) | null
  hasData: boolean
  /** When the shown data was read from the host, which may be an earlier launch's. */
  asOf: number | null
}): { offline: boolean; asOf: number | null; retry: (() => void) | null } | null {
  const state = useCalmConnectionState(connState, lastConnectedAt)
  // Data this document read stayed live until the connection dropped; stored data only until it was read.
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
  // Before a first connect, such as a relaunch over stored rows, the header's refresh line covers
  // connecting and the banner waits until the host is judged unreachable.
  const show =
    hasData &&
    state !== 'connected' &&
    state !== 'auth-failed' &&
    (lastConnectedAt !== null || outage)
  if (!show) {
    return null
  }
  // An app-resume nudge redials now and restarts the reconnect backoff.
  const retry = forceReconnect ?? (client ? () => client.notifyForeground('app-resume') : null)
  const readThisDocument = asOf !== null && asOf >= mountedAt
  return {
    offline: outage || state === 'disconnected',
    asOf: readThisDocument ? (droppedAt ?? asOf) : asOf,
    retry
  }
}

/**
 * Paper's info Banner at the top of a screen that still shows data while its desktop is unreachable.
 * Offline offers Retry; otherwise it is still redialing. An empty screen says it in its body instead.
 */
export function HostOfflineBanner({
  hostName,
  offline,
  asOf,
  onRetry
}: {
  hostName: string
  offline: boolean
  /** When the shown data was read from the host. */
  asOf: number | null
  onRetry: (() => void) | null
}) {
  const colors = useUiColors()
  const reduceMotion = useReduceMotion()
  const t = useMobileTranslation()
  const locale = useMobileUiLocale()
  return (
    <View className="px-4 py-2">
      <View
        className="flex-row gap-3 rounded-lg bg-info-subtle px-4 py-3"
        accessibilityLiveRegion="polite"
      >
        {offline ? (
          <Icon icon={CloudOff} size={20} color={colors.infoText} />
        ) : (
          <LoadingSpinner size={20} color={colors.infoText} />
        )}
        <View className="min-w-0 flex-1 basis-0 gap-1">
          <Text variant="subhead" weight="semibold" tone="info" numberOfLines={1}>
            {offline
              ? t('components.hostOfflineBanner.offline', 'Can’t reach {{host}}', {
                  host: hostName
                })
              : t('components.hostOfflineBanner.reconnecting', 'Reconnecting to {{host}}…', {
                  host: hostName
                })}
          </Text>
          {asOf !== null ? (
            <Text variant="subhead" numberOfLines={1}>
              {t('components.hostOfflineBanner.asOf', 'As of {{time}}', {
                time: formatOfflineAsOfTime(asOf, t, locale)
              })}
            </Text>
          ) : null}
          {offline && onRetry ? (
            <View className="pt-1">
              {/* Real padding for the 44 pt box: the page ignores hitSlop. */}
              <Pressable
                onPress={onRetry}
                accessibilityRole="button"
                className="-m-3 self-start p-3"
              >
                {({ pressed }) => (
                  <MotionSurface style={pressScaleStyle(pressed, reduceMotion)}>
                    <Text variant="subhead" weight="semibold">
                      {t('common.retry', 'Retry')}
                    </Text>
                  </MotionSurface>
                )}
              </Pressable>
            </View>
          ) : null}
        </View>
      </View>
    </View>
  )
}
