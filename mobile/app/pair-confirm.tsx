import { useCallback, useRef, useState } from 'react'
import { View, BackHandler, ScrollView, Text, type HostInstance } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useFocusEffect, useLocalSearchParams, useNavigation, useRouter } from 'expo-router'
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
import { radii, spacing, typography } from '../src/theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../src/theme/themed-styles'
import { useMobileTranslation } from '../src/i18n/use-mobile-translation'
import { formatConnectionLogHistory } from '../src/diagnostics/connection-diagnostics-report'
import { MobileStateView } from '../src/components/feedback/MobileStateView'
import { NavBar } from '../src/components/nav-bar/NavBar'
import { NavBarButton } from '../src/components/nav-bar/NavBarButton'
import { SheetPrimaryButton } from '../src/components/sheets/SheetPrimaryButton'
import { SheetSecondaryButton } from '../src/components/sheets/SheetSecondaryButton'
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
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const router = useRouter()
  const navigation = useNavigation()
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
    // A link opens this screen twice, over whatever it replaced (usePairingLinks and Expo's own /pair), so its Back goes Home.
    const { index, routes } = navigation.getState() ?? { index: 0, routes: [] }
    const beneath = routes[index - 1]?.name
    if (beneath !== undefined && beneath !== 'pair-confirm') {
      router.back()
    } else {
      router.replace('/')
    }
  }, [navigation, router])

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
            <View style={styles.identityCard}>
              {peerIdentity.endpointHost ? (
                <View style={styles.identityRow}>
                  <Text style={styles.identityLabel}>
                    {t('app.pairConfirm.addressLabel', 'Address')}
                  </Text>
                  <Text style={styles.identityValue} numberOfLines={1} ellipsizeMode="middle">
                    {peerIdentity.endpointHost}
                  </Text>
                </View>
              ) : null}
              {peerIdentity.fingerprint ? (
                <View
                  style={[
                    styles.identityRow,
                    peerIdentity.endpointHost ? styles.identityRowSeparated : null
                  ]}
                >
                  <Text style={styles.identityLabel}>
                    {t('app.pairConfirm.keyFingerprintLabel', 'Key fingerprint')}
                  </Text>
                  <Text style={styles.identityValue} selectable>
                    {peerIdentity.fingerprint}
                  </Text>
                </View>
              ) : null}
            </View>
          ) : null}
        </MobileStateView>
        <View style={[styles.foot, { paddingBottom: Math.max(insets.bottom, spacing.lg) }]}>
          <SheetPrimaryButton
            label={t('app.pairConfirm.pairButton', 'Pair')}
            onPress={() => void confirm()}
          />
          <SheetSecondaryButton label={t('common.cancel', 'Cancel')} onPress={cancel} />
        </View>
      </>
    )
  } else if (resolvedStatus === 'connecting') {
    body = (
      <View style={[styles.centered, { paddingBottom: insets.bottom }]}>
        <PairingProgress
          succeeded={paired}
          connectingLabel={t('app.pairConfirm.connecting', 'Connecting…')}
          labelStyle={styles.connectingText}
        />
      </View>
    )
  } else {
    // Scrolls so an opened log never pushes Back off screen.
    body = (
      <ScrollView contentContainerStyle={styles.scrollFill}>
        <MobileStateView
          icon={CircleAlert}
          title={t('app.pairScan.couldNotPair', 'Couldn’t pair')}
          message={resolvedErrorMessage}
          details={logs.length > 0 ? formatConnectionLogHistory(logs) : null}
          action={{ label: t('common.back', 'Back'), onPress: cancel }}
          bottomInset={insets.bottom}
        />
      </ScrollView>
    )
  }

  return (
    <View ref={setPairConfirmRootRef} style={[styles.container, { paddingTop: insets.top }]}>
      <NavBar
        leading={
          <NavBarButton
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

const stylesSheet = themedStyleSheet((colors) => ({
  container: {
    flex: 1,
    backgroundColor: colors.bgBase
  },
  scrollFill: { flexGrow: 1 },
  foot: {
    gap: spacing.sm,
    paddingHorizontal: spacing.lg
  },
  centered: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center'
  },
  connectingText: {
    color: colors.textSecondary,
    fontSize: typography.bodySize,
    marginTop: spacing.lg
  },
  identityCard: {
    backgroundColor: colors.bgPanel,
    borderColor: colors.borderSubtle,
    borderRadius: radii.control,
    borderWidth: 1,
    overflow: 'hidden'
  },
  identityRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm
  },
  identityRowSeparated: {
    borderTopColor: colors.separator,
    borderTopWidth: 1
  },
  identityLabel: {
    color: colors.textSecondary,
    fontSize: typography.metaSize
  },
  identityValue: {
    color: colors.textPrimary,
    flexShrink: 1,
    fontFamily: typography.monoFamily,
    fontSize: typography.metaSize,
    textAlign: 'right'
  }
}))
