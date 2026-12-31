import { useEffect, useRef } from 'react'
import { Platform, Pressable, StyleSheet, Text, View, type LayoutChangeEvent } from 'react-native'
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg'
import { CameraView } from 'expo-camera'
import { Clipboard as ClipboardIcon } from 'lucide-react-native'
import { ArrivalFade } from '../components/motion/ArrivalFade'
import { MotionView } from '../components/motion/css-transition'
import { MOTION_ROLES } from '../components/motion/motion-roles'
import { useMotionState } from '../components/motion/page-motion'
import { EASE_OUT } from '../components/motion/sheet-motion-values'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { CAMERA_INK, pairScanStylesSheet } from '../pair-scan-styles'
import { pressedStyle, spacing } from '../theme/mobile-theme'
import { useThemedStyles } from '../theme/themed-styles'
import { PairingProgress, ScanReticle } from './pairing-visuals'

const DIM = { duration: MOTION_ROLES.contentSwap.crossfadeMs, curve: EASE_OUT }

/** The full-bleed QR camera with its guide, and Paste code under it. A code it read pairs right here, over the last picture. */
export function PairScanCamera({
  live,
  pairing,
  problem,
  reticleSize,
  onLayout,
  onScanned,
  onPaste,
  onCancel,
  bottomInset
}: {
  live: boolean
  /** What became of the code it read; null while it looks for one. */
  pairing: 'connecting' | 'paired' | null
  /** Why the code in view is of no use, in place of the hint. */
  problem: string | null
  reticleSize: number
  onLayout: (event: LayoutChangeEvent) => void
  /** Kept on through pairing, as taking it away restarts Android's camera. */
  onScanned: (code: { data: string }) => void
  onPaste: () => void
  onCancel: () => void
  bottomInset: number
}) {
  const styles = useThemedStyles(pairScanStylesSheet)
  const t = useMobileTranslation()
  const camera = useRef<CameraView>(null)
  const read = pairing !== null
  const dim = useMotionState({ opacity: read ? 1 : 0 }, DIM)
  useEffect(() => {
    // iOS only: expo-camera's Android pause runs off the main thread, where CameraX refuses it.
    if (read && Platform.OS === 'ios') {
      void camera.current?.pausePreview().catch(() => {})
    }
  }, [read])
  return (
    <View style={styles.camera} onLayout={onLayout}>
      {live ? (
        <CameraView
          ref={camera}
          style={StyleSheet.absoluteFill}
          facing="back"
          barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
          onBarcodeScanned={onScanned}
        />
      ) : null}
      <MotionView
        ref={dim.ref}
        pointerEvents="none"
        style={[StyleSheet.absoluteFill, styles.cameraDim, dim.style]}
      />
      {live ? <ScanReticle size={reticleSize} decoded={read} /> : null}
      {read ? (
        <ArrivalFade animate style={styles.reticle}>
          <View style={{ maxWidth: reticleSize }}>
            <PairingProgress succeeded={pairing === 'paired'} ink={CAMERA_INK} />
          </View>
        </ArrivalFade>
      ) : null}
      <View style={[styles.cameraFoot, { paddingBottom: bottomInset + spacing.lg }]}>
        <CameraFootFade />
        {read ? null : (
          <ArrivalFade key={problem} animate={problem !== null}>
            <Text
              style={styles.cameraHint}
              accessibilityRole={problem ? 'alert' : undefined}
              accessibilityLiveRegion={problem ? 'polite' : undefined}
            >
              {problem ??
                t('app.pairScan.pointAtCode', 'Point at the code in Orca on your computer')}
            </Text>
          </ArrivalFade>
        )}
        <Pressable
          style={({ pressed }) => [
            styles.cameraPaste,
            pressed && pressedStyle,
            pairing === 'paired' && styles.gone
          ]}
          disabled={pairing === 'paired'}
          onPress={read ? onCancel : onPaste}
          accessibilityRole="button"
        >
          {read ? null : <ClipboardIcon size={17} color={CAMERA_INK} strokeWidth={2} />}
          <Text style={styles.cameraPasteLabel}>
            {read ? t('common.cancel', 'Cancel') : t('app.pairScan.pasteCode', 'Paste code')}
          </Text>
        </Pressable>
      </View>
    </View>
  )
}

// The camera never takes the app's theme: what sits on it is light text over a dark fade.
function CameraFootFade() {
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      <Svg width="100%" height="100%">
        <Defs>
          <LinearGradient id="pair-scan-foot-fade" x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0" stopColor="#000000" stopOpacity={0} />
            <Stop offset="1" stopColor="#000000" stopOpacity={0.6} />
          </LinearGradient>
        </Defs>
        <Rect width="100%" height="100%" fill="url(#pair-scan-foot-fade)" />
      </Svg>
    </View>
  )
}
