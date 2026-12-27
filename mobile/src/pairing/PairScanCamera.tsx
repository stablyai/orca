import { Pressable, StyleSheet, Text, View, type LayoutChangeEvent } from 'react-native'
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg'
import { CameraView } from 'expo-camera'
import { Clipboard as ClipboardIcon } from 'lucide-react-native'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { CAMERA_INK, pairScanStylesSheet } from '../pair-scan-styles'
import { pressedStyle, spacing } from '../theme/mobile-theme'
import { useThemedStyles } from '../theme/themed-styles'
import { ScanReticle } from './pairing-visuals'

/** The full-bleed QR camera with its guide, and Paste code under it. */
export function PairScanCamera({
  live,
  decoded,
  reticleSize,
  onLayout,
  onScanned,
  pasteAction,
  bottomInset
}: {
  live: boolean
  decoded: boolean
  reticleSize: number
  onLayout: (event: LayoutChangeEvent) => void
  onScanned: (code: { data: string }) => void
  pasteAction: { label: string; onPress: () => void }
  bottomInset: number
}) {
  const styles = useThemedStyles(pairScanStylesSheet)
  const t = useMobileTranslation()
  return (
    <View style={styles.camera} onLayout={onLayout}>
      {live ? (
        <>
          <CameraView
            style={StyleSheet.absoluteFill}
            facing="back"
            barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
            onBarcodeScanned={decoded ? undefined : onScanned}
          />
          <ScanReticle size={reticleSize} decoded={decoded} />
        </>
      ) : null}
      <View style={[styles.cameraFoot, { paddingBottom: bottomInset + spacing.lg }]}>
        <CameraFootFade />
        <Text style={styles.cameraHint}>
          {t('app.pairScan.pointAtCode', 'Point at the code in Orca on your computer')}
        </Text>
        <Pressable
          style={({ pressed }) => [styles.cameraPaste, pressed && pressedStyle]}
          onPress={pasteAction.onPress}
          accessibilityRole="button"
        >
          <ClipboardIcon size={17} color={CAMERA_INK} strokeWidth={2} />
          <Text style={styles.cameraPasteLabel}>{pasteAction.label}</Text>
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
