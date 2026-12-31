import { useCallback, useState } from 'react'
import { View, BackHandler, Text } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useFocusEffect, useLocalSearchParams, useNavigation, useRouter } from 'expo-router'
import { ChevronLeft, Laptop } from 'lucide-react-native'
import { pairConfirmServerName } from '../src/pairing/pair-confirm-server-name'
import { resolvePairingPeerIdentity } from '../src/pairing/pairing-peer-identity'
import {
  resolvePairConfirmRouteState,
  type PairConfirmRouteState
} from '../src/pairing/pair-confirm-state'
import { radii, spacing, typography } from '../src/theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../src/theme/themed-styles'
import { useMobileTranslation } from '../src/i18n/use-mobile-translation'
import { MobileStateView } from '../src/components/feedback/MobileStateView'
import { NavBar } from '../src/components/nav-bar/NavBar'
import { NavBarButton } from '../src/components/nav-bar/NavBarButton'
import { SheetPrimaryButton } from '../src/components/sheets/SheetPrimaryButton'
import { SheetSecondaryButton } from '../src/components/sheets/SheetSecondaryButton'
import { newCodeNeeded } from '../src/pairing/pairing-failure'
import { PairingConnectingView } from '../src/pairing/PairingConnectingView'
import { PairingFailureView } from '../src/pairing/PairingFailureView'
import { PastePairingCodeSheet } from '../src/pairing/PastePairingCodeSheet'
import { useFirstPairing } from '../src/pairing/use-first-pairing'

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
  const insets = useSafeAreaInsets()
  const pairing = useFirstPairing()
  const { state, stop } = pairing
  const [pasteVisible, setPasteVisible] = useState(false)

  const offer = routeState.offer
  const peerIdentity = offer ? resolvePairingPeerIdentity(offer) : null
  const failure =
    state.at === 'failed'
      ? state.failure
      : state.at === 'idle' && routeState.kind === 'error'
        ? newCodeNeeded(routeState.errorMessage)
        : null

  const cancel = useCallback(() => {
    stop()
    // A link opens this screen twice, over whatever it replaced (usePairingLinks and Expo's own /pair), so its Back goes Home.
    const { index, routes } = navigation.getState() ?? { index: 0, routes: [] }
    const beneath = routes[index - 1]?.name
    if (beneath !== undefined && beneath !== 'pair-confirm') {
      router.back()
    } else {
      router.replace('/')
    }
  }, [navigation, router, stop])

  useFocusEffect(
    useCallback(() => {
      const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
        cancel()
        return true
      })
      return () => subscription.remove()
    }, [cancel])
  )

  function openScan() {
    // Home first: Back from the camera would otherwise show this screen's own second copy.
    router.dismissTo('/')
    router.push('/pair-scan')
  }

  let body
  if (failure) {
    body = (
      <PairingFailureView
        failure={failure}
        camera={false}
        onRetry={pairing.retry}
        onScan={openScan}
        onPaste={() => setPasteVisible(true)}
        bottomInset={insets.bottom}
      />
    )
  } else if (offer && state.at === 'idle') {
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
            onPress={() => void pairing.pair(offer)}
          />
          <SheetSecondaryButton label={t('common.cancel', 'Cancel')} onPress={cancel} />
        </View>
      </>
    )
  } else {
    body = (
      <PairingConnectingView
        paired={state.at === 'paired'}
        onCancel={cancel}
        bottomInset={insets.bottom}
      />
    )
  }

  return (
    <View ref={pairing.rootRef} style={[styles.container, { paddingTop: insets.top }]}>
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
      <PastePairingCodeSheet
        visible={pasteVisible}
        onCode={(_code, pasted) => {
          setPasteVisible(false)
          void pairing.pair(pasted)
        }}
        onCancel={() => setPasteVisible(false)}
      />
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  container: {
    flex: 1,
    backgroundColor: colors.bgBase
  },
  foot: {
    gap: spacing.sm,
    paddingHorizontal: spacing.lg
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
