import { useCallback, useRef, useState } from 'react'
import { BackHandler, type HostInstance } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router'
import { ChevronLeft, CircleAlert, Laptop } from 'lucide-react-native'
import { pairConfirmServerName } from '../src/pairing/pair-confirm-server-name'
import { resolvePairingPeerIdentity } from '../src/pairing/pairing-peer-identity'
import {
  resolvePairConfirmRouteState,
  type PairConfirmRouteState
} from '../src/pairing/pair-confirm-state'
import {
  startPreProfilePairing,
  type PreProfilePairingAttempt
} from '../src/pairing/pre-profile-pairing-coordinator'
import type { ConnectionLogEntry } from '../src/diagnostics/connection/connection-log-types'
import { useRefreshHostClient } from '../src/transport/connection/host-client-hooks'
import { useMobileTranslation } from '../src/i18n/use-mobile-translation'
import { formatConnectionLogHistory } from '../src/diagnostics/connection-diagnostics-report'
import { MobileStateView } from '../src/components/feedback/MobileStateView'
import { Bar } from '../src/ui/components/Bar'
import { Button } from '../src/ui/components/Button'
import { IconButton } from '../src/ui/components/IconButton'
import { Text } from '../src/ui/components/Text'
import { cn, ScrollView, View } from '../src/ui/primitives'
import {
  loadMobileOnboardingSteps,
  mobileOnboardingDestination
} from '../src/onboarding/mobile-onboarding-plan'
import {
  PAIRING_SUCCESS_HOLD_MS,
  PairingProgress,
  waitForBeat
} from '../src/pairing/pairing-visuals'
import { triggerError, triggerSuccess } from '../src/platform/haptics/haptics'
import { getPairingFailureMessage } from '../src/pairing/pairing-failure-message'

type Status = 'awaiting-confirm' | 'connecting' | 'error'

// Bound initial pairing at ~25s (one connect timeout plus retry) so broken routes show an actionable error/log; live RPC retries indefinitely.
const PAIRING_OVERALL_TIMEOUT_MS = 25_000

export default function PairConfirmScreen() {
  const t = useMobileTranslation()
  const params = useLocalSearchParams<{ code?: string | string[] }>()
  const code = typeof params.code === 'string' ? params.code : undefined
  return (
    <PairConfirmContent
      key={code}
      // Named only when this phone's own page asked that server for the pairing.
      serverName={pairConfirmServerName(code)}
      routeState={resolvePairConfirmRouteState(params.code, t)}
    />
  )
}

function PairConfirmContent({
  routeState,
  serverName
}: {
  routeState: PairConfirmRouteState
  serverName: string | null
}) {
  const t = useMobileTranslation()
  const router = useRouter()
  const refreshHostClient = useRefreshHostClient()
  const insets = useSafeAreaInsets()
  const [status, setStatus] = useState<Status>('awaiting-confirm')
  const [paired, setPaired] = useState(false)
  const [errorMessage, setErrorMessage] = useState('')
  const [logs, setLogs] = useState<ConnectionLogEntry[]>([])
  // Ref keeps RPC callback logs current and batches bursty state updates.
  const logsRef = useRef<ConnectionLogEntry[]>([])
  const mountedRef = useRef(true)
  const activePairingAttemptRef = useRef<PreProfilePairingAttempt | null>(null)

  const offer = routeState.offer
  const peerIdentity = offer ? resolvePairingPeerIdentity(offer) : null
  const resolvedStatus =
    status === 'awaiting-confirm' && routeState.kind === 'error' ? 'error' : status
  const resolvedErrorMessage =
    status === 'awaiting-confirm' && routeState.kind === 'error'
      ? routeState.errorMessage
      : errorMessage

  const cancel = useCallback(() => {
    mountedRef.current = false
    activePairingAttemptRef.current?.dispose()
    activePairingAttemptRef.current = null
    router.replace('/')
  }, [router])

  useFocusEffect(
    useCallback(() => {
      const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
        cancel()
        return true
      })
      return () => subscription.remove()
    }, [cancel])
  )

  const setPairConfirmRootRef = useCallback((node: HostInstance | null): void => {
    if (node !== null) {
      mountedRef.current = true
      return
    }
    // Dispose pairing on route detach: attempts can outlive the visible screen, before passive cleanup.
    mountedRef.current = false
    activePairingAttemptRef.current?.dispose()
    activePairingAttemptRef.current = null
  }, [])

  async function confirm() {
    if (!offer) {
      return
    }
    setStatus('connecting')
    logsRef.current = []
    setLogs([])
    activePairingAttemptRef.current?.dispose()

    const attempt = startPreProfilePairing({
      offer,
      timeoutMs: PAIRING_OVERALL_TIMEOUT_MS,
      connectOptions: {
        onLog: (entry) => {
          if (!mountedRef.current || activePairingAttemptRef.current !== attempt) {
            return
          }
          logsRef.current = [...logsRef.current, entry]
          setLogs(logsRef.current)
        }
      }
    })
    activePairingAttemptRef.current = attempt
    try {
      const { hostId } = await attempt.result
      const attemptIsCurrent = activePairingAttemptRef.current === attempt
      attempt.dispose()
      if (activePairingAttemptRef.current === attempt) {
        activePairingAttemptRef.current = null
      }
      if (!mountedRef.current || !attemptIsCurrent) {
        return
      }
      // Re-pair reuses host id; close cached client so it reloads the persisted endpoint/relay (STA-1840).
      refreshHostClient(hostId)
      setPaired(true)
      triggerSuccess()
      const [onboardingSteps] = await Promise.all([
        loadMobileOnboardingSteps(),
        waitForBeat(PAIRING_SUCCESS_HOLD_MS)
      ])
      if (!mountedRef.current) {
        return
      }
      router.replace(mobileOnboardingDestination(onboardingSteps, hostId))
    } catch (err) {
      const timedOut = attempt.timedOut
      const attemptIsCurrent = activePairingAttemptRef.current === attempt
      attempt.dispose()
      if (activePairingAttemptRef.current === attempt) {
        activePairingAttemptRef.current = null
      }
      if (!mountedRef.current || !attemptIsCurrent) {
        return
      }
      console.warn('[pair-confirm] connect failed', err)
      triggerError()
      setStatus('error')
      setErrorMessage(
        getPairingFailureMessage({
          screen: 'confirm',
          error: err,
          timedOut,
          timeoutMs: PAIRING_OVERALL_TIMEOUT_MS,
          t
        })
      )
    }
  }

  let body
  if (offer && resolvedStatus === 'awaiting-confirm') {
    body = (
      <>
        {/* The old state view: only it lays the identity card under the message. */}
        <MobileStateView
          icon={Laptop}
          title={
            serverName
              ? t('app.pairConfirm.pairNamedServer', 'Pair with {{server}}?', {
                  server: serverName
                })
              : t('app.pairConfirm.pairThisComputer', 'Pair with this computer?')
          }
          message={t('app.pairConfirm.onlyYourOwn', 'Only pair with a computer you trust.')}
        >
          {peerIdentity && (peerIdentity.endpointHost || peerIdentity.fingerprint) ? (
            <View className="overflow-hidden rounded-md border border-separator bg-card">
              {peerIdentity.endpointHost ? (
                <View className="flex-row items-center justify-between gap-3 px-3 py-2">
                  <Text variant="footnote" tone="muted">
                    {t('app.pairConfirm.addressLabel', 'Address')}
                  </Text>
                  <Text
                    variant="mono"
                    numberOfLines={1}
                    ellipsizeMode="middle"
                    className="shrink text-right"
                  >
                    {peerIdentity.endpointHost}
                  </Text>
                </View>
              ) : null}
              {peerIdentity.fingerprint ? (
                <View
                  className={cn(
                    'flex-row items-center justify-between gap-3 px-3 py-2',
                    peerIdentity.endpointHost && 'border-t border-separator'
                  )}
                >
                  <Text variant="footnote" tone="muted">
                    {t('app.pairConfirm.keyFingerprintLabel', 'Key fingerprint')}
                  </Text>
                  <Text variant="mono" selectable className="shrink text-right">
                    {peerIdentity.fingerprint}
                  </Text>
                </View>
              ) : null}
            </View>
          ) : null}
        </MobileStateView>
        <View className="gap-2 px-4" style={{ paddingBottom: Math.max(insets.bottom, 16) }}>
          <Button
            size="lg"
            label={t('app.pairConfirm.pairButton', 'Pair')}
            onPress={() => void confirm()}
          />
          <Button
            size="lg"
            variant="secondary"
            label={t('common.cancel', 'Cancel')}
            onPress={cancel}
          />
        </View>
      </>
    )
  } else if (resolvedStatus === 'connecting') {
    body = (
      <View className="flex-1 items-center justify-center" style={{ paddingBottom: insets.bottom }}>
        <PairingProgress
          succeeded={paired}
          connectingLabel={t('app.pairConfirm.connecting', 'Connecting…')}
        />
      </View>
    )
  } else {
    // Scrolls so an opened log never pushes Back to home off screen.
    body = (
      // The old state view: only it can open the connection log under the message.
      <ScrollView contentContainerClassName="grow">
        <MobileStateView
          icon={CircleAlert}
          title={t('app.pairScan.couldNotPair', 'Couldn’t pair')}
          message={resolvedErrorMessage}
          details={logs.length > 0 ? formatConnectionLogHistory(logs) : null}
          action={{ label: t('app.pairConfirm.backToHome', 'Back to home'), onPress: cancel }}
          bottomInset={insets.bottom}
        />
      </ScrollView>
    )
  }

  return (
    <View
      ref={setPairConfirmRootRef}
      className="flex-1 bg-background"
      style={{ paddingTop: insets.top }}
    >
      <Bar
        leading={
          <IconButton
            icon={ChevronLeft}
            accessibilityLabel={t('common.back', 'Back')}
            onPress={cancel}
          />
        }
      />
      {body}
    </View>
  )
}
