import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react'
import { AppState, View, Linking } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useCameraPermissions } from 'expo-camera'
import { useFocusEffect, useRouter } from 'expo-router'
import { CameraOff, ChevronLeft } from 'lucide-react-native'
import type { PairingOffer } from '../../src/shared/remote-runtime/pairing/mobile-relay-pairing-offer'
import { decodePairingUrl, parsePastedPairingCode } from '../src/pairing/pairing'
import { getPairingScanErrorMessage } from '../src/pairing/pairing-scan-error-message'
import { takePastedPairingCode } from '../src/pairing/pasted-pairing-code'
import { useThemedStyles } from '../src/theme/themed-styles'
import { useMobileTranslation } from '../src/i18n/use-mobile-translation'
import { NavBar } from '../src/components/nav-bar/NavBar'
import { NavBarButton } from '../src/components/nav-bar/NavBarButton'
import { MobileStateView } from '../src/components/feedback/MobileStateView'
import { ArrivalFade } from '../src/components/motion/ArrivalFade'
import { pairScanStylesSheet } from '../src/pair-scan-styles'
import { triggerSelection } from '../src/platform/haptics/haptics'
import { newCodeNeeded } from '../src/pairing/pairing-failure'
import { PairingConnectingView } from '../src/pairing/PairingConnectingView'
import { PairingFailureView } from '../src/pairing/PairingFailureView'
import { PairScanCamera } from '../src/pairing/PairScanCamera'
import { PastePairingCodeSheet } from '../src/pairing/PastePairingCodeSheet'
import { useFirstPairing } from '../src/pairing/use-first-pairing'
import { usePairScanReticleSize } from '../src/pairing/use-pair-scan-reticle-size'
import { useStrayCodeHint } from '../src/pairing/use-stray-code-hint'

export default function PairScanScreen() {
  const styles = useThemedStyles(pairScanStylesSheet)
  const t = useMobileTranslation()
  const router = useRouter()
  const insets = useSafeAreaInsets()
  // Feed's Paste code hands its code over in memory; it pairs without the camera.
  const [pastedCode] = useState(takePastedPairingCode)
  const [permission, requestPermission, getPermission] = useCameraPermissions()
  const pairing = useFirstPairing(pastedCode ? 'connecting' : 'idle')
  const { state } = pairing
  const [pasteVisible, setPasteVisible] = useState(false)
  const [cameraAsked, setCameraAsked] = useState(false)
  // Which way the last code came in, so a failure offers that way again.
  const [scanned, setScanned] = useState(pastedCode === null)
  // A scanned code pairs over the camera's last picture; a paste or a retry gets a page of its own.
  const [onCamera, setOnCamera] = useState(pastedCode === null)
  const { reticleSize, measureCamera } = usePairScanReticleSize()
  const stray = useStrayCodeHint()
  // The camera keeps reading codes; only the first one that can pair counts.
  const scanningRef = useRef(pastedCode === null)
  const [focused, setFocused] = useState(true)
  useFocusEffect(
    useCallback(() => {
      setFocused(true)
      return () => setFocused(false)
    }, [])
  )

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (next) => {
      if (next === 'active') {
        void getPermission().catch(() => {})
      }
    })
    return () => subscription.remove()
  }, [getPermission])

  function handleBarCodeScanned({ data }: { data: string }) {
    if (!scanningRef.current) {
      return
    }
    const offer = decodePairingUrl(data)
    if (!offer) {
      stray.showStrayCode(data, getPairingScanErrorMessage(data, t))
      return
    }
    scanningRef.current = false
    setScanned(true)
    triggerSelection()
    void pairing.pair(offer)
  }

  function pairPasted(offer: PairingOffer) {
    setPasteVisible(false)
    scanningRef.current = false
    setScanned(false)
    setOnCamera(false)
    void pairing.pair(offer)
  }

  const pairHandedOver = useEffectEvent((code: string) => {
    const offer = parsePastedPairingCode(code)
    if (offer) {
      void pairing.pair(offer)
      return
    }
    // A page from an older computer hands over whatever was pasted.
    pairing.fail(
      newCodeNeeded(
        t(
          'app.pairScan.invalidPairingCode',
          'Not a valid pairing code — copy it from your computer and paste again'
        )
      )
    )
  })
  const handedOverRef = useRef(false)
  useEffect(() => {
    if (pastedCode && !handedOverRef.current) {
      handedOverRef.current = true
      pairHandedOver(pastedCode)
    }
  }, [pastedCode])

  // Scan code already asked for the camera: the system prompt opens with the screen, no Continue page.
  const cameraUndecided = permission !== null && !permission.granted && permission.canAskAgain
  useEffect(() => {
    if (cameraUndecided && !cameraAsked && state.at === 'idle' && !pasteVisible) {
      void requestPermission()
        .catch(() => {})
        .finally(() => setCameraAsked(true))
    }
  }, [cameraAsked, cameraUndecided, pasteVisible, requestPermission, state.at])

  function scanAgain() {
    pairing.reset()
    setOnCamera(true)
    scanningRef.current = true
  }

  function retry() {
    setOnCamera(false)
    pairing.retry()
  }

  function leave() {
    pairing.stop()
    router.back()
  }

  // The sheet opens over whatever is showing; only submitting a code moves on.
  const openPaste = () => setPasteVisible(true)
  const failed = state.at === 'failed'
  const covered = failed || !onCamera
  const cameraOff =
    permission && !permission.granted && (!permission.canAskAgain || cameraAsked)
      ? permission
      : null

  return (
    <View ref={pairing.rootRef} style={[styles.container, { paddingTop: insets.top }]}>
      <NavBar
        leading={
          <NavBarButton
            icon={ChevronLeft}
            accessibilityLabel={t('common.back', 'Back')}
            onPress={leave}
          />
        }
        title={covered ? undefined : t('app.pairScan.scanCode', 'Scan code')}
      />
      <View style={styles.fill}>
        <View
          style={styles.fill}
          accessibilityElementsHidden={covered}
          importantForAccessibility={covered ? 'no-hide-descendants' : 'auto'}
        >
          {cameraOff ? (
            <MobileStateView
              icon={CameraOff}
              title={t('app.pairScan.cameraOff', 'Camera is off')}
              message={t(
                'app.pairScan.allowCameraOrPaste',
                'Allow the camera to scan, or paste the code.'
              )}
              secondaryAction={{
                label: t('app.pairScan.pasteCode', 'Paste code'),
                onPress: openPaste
              }}
              action={
                cameraOff.canAskAgain
                  ? {
                      label: t('app.pairScan.allowCamera', 'Allow camera'),
                      onPress: () => void requestPermission()
                    }
                  : {
                      label: t('app.pairScan.openSettings', 'Open Settings'),
                      onPress: () => void Linking.openSettings()
                    }
              }
              bottomInset={insets.bottom}
            />
          ) : (
            <PairScanCamera
              // Pause camera behind paste sheet or unfocused routes to save power and prevent unnoticed scans.
              live={permission?.granted === true && !pasteVisible && focused && !covered}
              pairing={covered || state.at === 'idle' ? null : state.at}
              problem={stray.hint}
              reticleSize={reticleSize}
              onLayout={measureCamera}
              onScanned={handleBarCodeScanned}
              onPaste={openPaste}
              onCancel={leave}
              bottomInset={insets.bottom}
            />
          )}
        </View>
        {covered ? (
          <ArrivalFade animate={pastedCode === null} style={styles.over}>
            {failed ? (
              <PairingFailureView
                failure={state.failure}
                camera={scanned}
                onRetry={retry}
                onScan={scanAgain}
                onPaste={openPaste}
                bottomInset={insets.bottom}
              />
            ) : (
              <PairingConnectingView
                paired={state.at === 'paired'}
                onCancel={leave}
                bottomInset={insets.bottom}
              />
            )}
          </ArrivalFade>
        ) : null}
      </View>
      <PastePairingCodeSheet
        visible={pasteVisible}
        onCode={(_code, offer) => pairPasted(offer)}
        onCancel={() => setPasteVisible(false)}
      />
    </View>
  )
}
