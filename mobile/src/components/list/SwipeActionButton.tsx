import type { LucideIcon } from 'lucide-react-native'
import { Platform, Pressable } from 'react-native'
import Animated, { useAnimatedStyle, type SharedValue } from 'react-native-reanimated'
import { feedback, radii } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColorScheme } from '../../theme/use-mobile-color-scheme'
import { useTapAfterFlick } from './use-tap-after-flick'

// Measured from iOS 27's own lists: round buttons, evenly apart, on whatever the row slid off.
const ACTION_SIZE = 50
const ACTION_GAP = 10
/** The width `count` actions uncover; a release heading past half of it settles open. */
export const actionsWidth = (count: number): number =>
  count === 0 ? 0 : count * (ACTION_SIZE + ACTION_GAP) + ACTION_GAP
/** The row is a full card this far into a swipe. */
const CARD_AFTER_PX = 24
// WebKit leaves a blended layer's corners square over a moving spinner unless the row is clipped by path too.
const ON_PAGE = Platform.OS === 'web'

export type SwipeRowAction = {
  label: string
  accessibilityLabel: string
  icon: LucideIcon
  background: string
  foreground: string
  onPress: () => void
}

/** A slid row is a card of its own: its corners round and it lifts off the list's surface. */
export function useSwipedCard(offset: SharedValue<number>) {
  const styles = useThemedStyles(stylesSheet)
  // Web has no worklet plugin; mapper hooks need this explicit dependency list.
  const rowStyle = useAnimatedStyle(() => {
    const card = Math.min(Math.abs(offset.value) / CARD_AFTER_PX, 1)
    return {
      transform: [{ translateX: offset.value }],
      borderRadius: radii.group * card,
      overflow: card > 0 ? ('hidden' as const) : ('visible' as const),
      ...(ON_PAGE && { clipPath: card > 0 ? `inset(0px round ${radii.group * card}px)` : 'none' })
    }
  }, [offset])
  // Over the row, since many paint a background of their own; the blend tints that and leaves the words as bright.
  const blend = useMobileColorScheme() === 'dark' ? 'lighten' : 'darken'
  const tint = useAnimatedStyle(() => {
    const card = Math.min(Math.abs(offset.value) / CARD_AFTER_PX, 1)
    return { opacity: card, mixBlendMode: card > 0 ? blend : ('normal' as const) }
  }, [offset, blend])
  return { rowStyle, cardStyle: [styles.card, tint] }
}

/**
 * One round button. The set spreads and grows out from the row's edge as the row makes room, and a
 * pull past it stretches the outermost one into a capsule.
 */
export function SwipeActionButton({
  action,
  offset,
  filled,
  side,
  edge,
  place,
  count,
  disabled = false,
  onPress
}: {
  action: SwipeRowAction
  offset: SharedValue<number>
  /** 0 to 1 as the outermost button takes the others' room, on a swipe that runs it. */
  filled?: SharedValue<number>
  side: 'leading' | 'trailing'
  edge: 'left' | 'right'
  /** Counted in from the row's edge. */
  place: number
  count: number
  disabled?: boolean
  onPress: () => void
}) {
  const styles = useThemedStyles(stylesSheet)
  const Icon = action.icon
  const tap = useTapAfterFlick(onPress, disabled)
  const inward = side === 'leading' ? 1 : -1
  const full = actionsWidth(count)
  const rest = ACTION_GAP + place * (ACTION_SIZE + ACTION_GAP)
  const style = useAnimatedStyle(() => {
    const room = Math.max(0, offset.value * inward)
    const grown = Math.min(room / full, 1)
    const spare = Math.max(0, room - full)
    const taken = filled ? filled.value : 0
    const others = (count - 1) * (ACTION_SIZE + ACTION_GAP) * taken
    const middle = rest + (place > 0 ? spare : 0) + ACTION_SIZE / 2
    return {
      opacity: place > 0 ? 1 - taken : 1,
      width: ACTION_SIZE + (place === 0 ? spare + others : 0),
      transform: [{ translateX: inward * (middle * grown - ACTION_SIZE / 2) }, { scale: grown }]
    }
  }, [offset, filled, inward, full, rest, place, count])
  return (
    <Animated.View style={[styles.slot, { [edge]: 0 }, style]}>
      <Pressable
        style={({ pressed }) => [
          styles.action,
          { backgroundColor: action.background },
          pressed && styles.actionPressed
        ]}
        hitSlop={ACTION_GAP / 2}
        disabled={disabled}
        {...tap}
        accessibilityRole="button"
        accessibilityLabel={action.accessibilityLabel}
      >
        <Icon size={22} color={action.foreground} strokeWidth={2} />
      </Pressable>
    </Animated.View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  slot: { position: 'absolute', top: 0, bottom: 0, justifyContent: 'center' },
  // A row shorter than the button keeps a point clear above and below it.
  action: {
    height: ACTION_SIZE,
    maxHeight: '96%',
    borderRadius: radii.button,
    alignItems: 'center',
    justifyContent: 'center'
  },
  actionPressed: { opacity: feedback.pressedOpacity },
  card: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: colors.translucentFill
  }
}))
