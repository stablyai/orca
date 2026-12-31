import type { ReactNode } from 'react'
import { StyleSheet, Text, View } from 'react-native'
import Animated, { useAnimatedStyle } from 'react-native-reanimated'
import Svg, { Path, Rect } from 'react-native-svg'
import { hostOs } from '../../platform/host-os'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { STAGE_WIDTH } from '../announcement'
import { useEased } from './use-eased'

const BEZEL = 8
const SCREEN_WIDTH = STAGE_WIDTH
const SCREEN_HEIGHT = 844
const SETTLE_MS = 900

/** The phone in a scene, showing a full-size screen and rising past the stage's lower edge. */
export function ScenePhone(props: {
  /** Where its top edge sits on the stage, and how large it is drawn. */
  top: number
  scale: number
  /** Dims the screen, so a piece lifted off it stands out. */
  dimmed?: boolean
  moving: boolean
  children: ReactNode
}) {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const android = hostOs() === 'android'
  const top = useEased(props.top, { moving: props.moving, ms: SETTLE_MS })
  const scale = useEased(props.scale, { moving: props.moving, ms: SETTLE_MS })
  const dim = useEased(props.dimmed ? 0.42 : 0, { moving: props.moving, ms: 500 })
  // Never `scale`: it shrinks depth too, and iOS then draws the whole phone at 1x, blurring its text.
  const frameStyle = useAnimatedStyle(
    () => ({
      transform: [{ translateY: top.get() }, { scaleX: scale.get() }, { scaleY: scale.get() }]
    }),
    [top, scale]
  )
  const dimStyle = useAnimatedStyle(() => ({ opacity: dim.get() }), [dim])
  return (
    <Animated.View style={[styles.frame, android && styles.frameAndroid, frameStyle]}>
      <View style={[styles.screen, android && styles.screenAndroid]}>
        {props.children}
        <SceneStatusBar color={colors.textPrimary} android={android} />
        <Animated.View style={[styles.dim, dimStyle]} pointerEvents="none" />
      </View>
    </Animated.View>
  )
}

function SceneStatusBar({ color, android }: { color: string; android: boolean }) {
  const styles = useThemedStyles(stylesSheet)
  return (
    <View style={styles.status} pointerEvents="none">
      <Text
        style={[styles.time, android && styles.timeAndroid, { color }]}
        allowFontScaling={false}
      >
        9:41
      </Text>
      <View style={android ? styles.camera : styles.island} />
      <Svg width={70} height={14} viewBox="0 0 70 14" style={styles.signals}>
        <Rect y={8} width={3.2} height={5} rx={1} fill={color} />
        <Rect x={5} y={5.6} width={3.2} height={7.4} rx={1} fill={color} />
        <Rect x={10} y={3} width={3.2} height={10} rx={1} fill={color} />
        <Rect x={15} y={0.6} width={3.2} height={12.4} rx={1} fill={color} />
        <Path
          fill={color}
          d="M31.5 2.6c2.4 0 4.6.9 6.2 2.5l1.2-1.3A10.6 10.6 0 0 0 31.5.8c-2.900 0-5.500 1.100-7.400 3l1.200 1.300a8.900 8.900 0 0 1 6.200-2.500Zm0 3.900c1.300 0 2.500.5 3.400 1.400l1.300-1.300a6.700 6.700 0 0 0-9.400 0l1.300 1.300c.9-.9 2.100-1.400 3.400-1.400Zm2 3a2.900 2.900 0 0 0-4 0l2 2.100 2-2.100Z"
        />
        <Rect
          x={44.5}
          y={1}
          width={21}
          height={12}
          rx={3.8}
          fill="none"
          stroke={color}
          strokeOpacity={0.4}
        />
        <Rect x={46.2} y={2.7} width={17.6} height={8.6} rx={2.3} fill={color} />
      </Svg>
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  frame: {
    position: 'absolute',
    top: 0,
    left: -BEZEL,
    width: SCREEN_WIDTH + BEZEL * 2,
    height: SCREEN_HEIGHT + BEZEL * 2,
    padding: BEZEL,
    borderRadius: 62,
    // Black glass and a grey metal edge in both themes, as phones are.
    backgroundColor: '#050506',
    borderWidth: 1.5,
    borderColor: '#55585f',
    transformOrigin: 'top center',
    boxShadow: '0 40px 90px rgba(0, 0, 0, 0.5), 0 12px 30px rgba(0, 0, 0, 0.35)'
  },
  frameAndroid: { borderRadius: 46 },
  screen: { flex: 1, borderRadius: 54, overflow: 'hidden', backgroundColor: colors.groupedPage },
  screenAndroid: { borderRadius: 38 },
  dim: { ...StyleSheet.absoluteFill, backgroundColor: '#000000' },
  status: { position: 'absolute', top: 0, left: 0, right: 0, height: 50 },
  time: {
    position: 'absolute',
    left: 44,
    top: 18,
    fontSize: 16,
    lineHeight: 20,
    fontWeight: '600'
  },
  timeAndroid: { left: 24, top: 13, fontSize: 14, fontWeight: '500' },
  island: {
    position: 'absolute',
    top: 11,
    left: (SCREEN_WIDTH - 124) / 2,
    width: 124,
    height: 36,
    borderRadius: 20,
    backgroundColor: '#000000'
  },
  camera: {
    position: 'absolute',
    top: 15,
    left: (SCREEN_WIDTH - 16) / 2,
    width: 16,
    height: 16,
    borderRadius: 8,
    backgroundColor: '#000000'
  },
  signals: { position: 'absolute', right: 26, top: 20 }
}))
