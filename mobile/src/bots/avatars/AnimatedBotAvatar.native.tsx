import { requireOptionalNativeModule } from 'expo-modules-core'
import { useIsFocused } from 'expo-router'
import { useContext, useEffect, useState, type ReactNode } from 'react'
import { Dimensions, Platform, StyleSheet, View, type ViewInstance } from 'react-native'
import { BOT_AVATAR_SIZE } from '../../../../src/shared/bot-avatar'
import {
  useAgentRowVisible,
  useAgentSpinnerActive
} from '../../agents/presentation/agent-spinner-visibility'
import { useAppActive, useSharedNowSnapshot } from '../../hooks/use-now'
import { useRouteShown } from '../../navigation/route-shown'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import type { AnimatedBotAvatarProps } from './AnimatedBotAvatar'
import { BotFaceVisibilityKey } from './BotFace'
import { createPlaybackBudget } from './bot-avatar-playback-budget'

// Avoid loading expo-image for stills and on older clients without its native module.
function loadPlayer(): typeof import('expo-image').Image | null {
  return requireOptionalNativeModule('ExpoImage') ? require('expo-image').Image : null
}

// At most six players. Android's MATRIX scale can retain four full-size RGBA canvases per drawable.
const standardPixels = BOT_AVATAR_SIZE ** 2
const pixelLimit = 6 * standardPixels
const reserve = createPlaybackBudget(pixelLimit)

function PlaybackSlot({
  cost,
  still,
  children
}: {
  cost: number
  still: ReactNode
  children: ReactNode
}) {
  const [ready, setReady] = useState(false)
  useEffect(() => reserve(cost, () => setReady(true)), [cost])
  return ready ? children : still
}

function onScreen(view: ViewInstance | null): boolean {
  if (!view?.getBoundingClientRect) {
    return false
  }
  const bounds = view.getBoundingClientRect()
  const { width, height } = Dimensions.get('window')
  return (
    bounds.right > 0 &&
    bounds.bottom > 0 &&
    bounds.left < width &&
    bounds.top < height &&
    bounds.width > 0 &&
    bounds.height > 0
  )
}

export function AnimatedBotAvatar({ uri, pixels, style, children }: AnimatedBotAvatarProps) {
  const [Player] = useState(loadPlayer)
  const [failed, setFailed] = useState(false)
  const [tile, setTile] = useState<ViewInstance | null>(null)
  const active = useAppActive()
  const focused = useIsFocused()
  const shown = useRouteShown()
  const tab = useAgentSpinnerActive()
  const row = useAgentRowVisible(useContext(BotFaceVisibilityKey))
  const reduced = useReduceMotion()
  // iOS requests a thumbnail at the physical size of the tile.
  const cost = Platform.OS === 'android' ? Math.max(standardPixels, pixels) : standardPixels
  const enabled =
    !!Player &&
    cost <= pixelLimit &&
    !failed &&
    active &&
    focused &&
    shown &&
    tab &&
    row &&
    !reduced
  // The Bots tab uses a ScrollView. Share one foreground clock and render only on visibility changes.
  const visible = useSharedNowSnapshot(250, () => enabled && onScreen(tile), enabled)
  // Unmount on pause: changing autoplay alone doesn't stop a drawable already playing on Android.
  return (
    <View ref={setTile} style={style} collapsable={false}>
      {Player && visible ? (
        <PlaybackSlot cost={cost} still={children}>
          <Player
            source={{ uri }}
            style={StyleSheet.absoluteFill}
            accessibilityIgnoresInvertColors
            cachePolicy="none"
            enforceEarlyResizing
            contentFit="cover"
            onError={() => setFailed(true)}
            onLoad={({ source }) => {
              if (source.isAnimated === false) {
                setFailed(true)
              }
            }}
          />
        </PlaybackSlot>
      ) : (
        children
      )}
    </View>
  )
}
