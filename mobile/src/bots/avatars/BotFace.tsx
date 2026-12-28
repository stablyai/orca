import { Gauge, Moon } from 'lucide-react-native'
import type { ReactNode } from 'react'
import { Text, View } from 'react-native'
import { WorkingRing } from '../../agents/presentation/AgentStateDot'
import type { BotAvatarPose } from '../../../../src/shared/bot-avatar'
import { radii } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'

export type BotFaceState = 'ask' | 'work' | 'new' | 'asleep' | 'idle'

/** The animation a picture in this face plays. */
export function botFacePose(state: BotFaceState): BotAvatarPose | null {
  return state === 'work'
    ? 'working'
    : state === 'ask'
      ? 'needsYou'
      : state === 'new'
        ? 'done'
        : null
}

/** A row's face lane: the ring around a bot's picture. What nests under a bot lines up with it. */
export const BOT_LANE = 40

// The Feed strip's large faces and the Bots list's row faces: one look, two sizes.
const SIZES = {
  strip: { ring: 64, avatar: 54, stroke: 2.5, badge: 20, dot: 16, border: 2.5, inset: 2, mark: 11 },
  row: { ring: BOT_LANE, avatar: 32, stroke: 2, badge: 15, dot: 11, border: 2, inset: -1, mark: 9 }
} as const

/** A bot's or room's round face with its state: an orange ring and "?" when it asks, a turning ring
 *  while it works, a green dot when it finished unread, faded with a moon when asleep. A usage-limit
 *  stop shows the amber gauge instead of a badge. */
export function BotFace(props: {
  state: BotFaceState
  size: keyof typeof SIZES
  stopped?: boolean
  /** What it sits on, when not the grouped page: the badge is cut out of it. */
  surface?: string
  /** Matches an enclosing FlatList keyExtractor so off-screen working rings pause. */
  visibilityKey?: string
  /** Draws the picture at the size this face gives it. */
  children: (avatarSize: number) => ReactNode
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const { state } = props
  const surface = props.surface ?? colors.groupedPage
  const size = SIZES[props.size]
  const badge = (fill: string, side: number = size.badge) => ({
    width: side,
    height: side,
    right: size.inset + (size.badge - side) / 2,
    bottom: size.inset + (size.badge - side) / 2,
    borderWidth: size.border,
    borderColor: surface,
    backgroundColor: fill
  })
  return (
    <View
      style={{
        width: size.ring,
        height: size.ring,
        alignItems: 'center',
        justifyContent: 'center'
      }}
    >
      {state === 'ask' ? (
        <View
          style={[styles.ring, { width: size.ring, height: size.ring, borderWidth: size.stroke }]}
        />
      ) : null}
      {state === 'work' ? (
        <WorkingRing
          size={size.ring}
          strokeWidth={size.stroke}
          style={styles.ringAt}
          visibilityKey={props.visibilityKey}
        />
      ) : null}
      <View style={state === 'asleep' ? styles.asleep : undefined}>
        {props.children(size.avatar)}
      </View>
      {props.stopped ? (
        <View style={[styles.badge, badge(surface)]}>
          <Gauge size={size.mark + 1} color={colors.statusAmber} />
        </View>
      ) : state === 'ask' ? (
        <View style={[styles.badge, badge(colors.agentQuestion)]}>
          <Text style={[styles.mark, { fontSize: size.mark, lineHeight: size.mark + 2 }]}>?</Text>
        </View>
      ) : state === 'new' ? (
        <View style={[styles.badge, badge(colors.agentDone, size.dot)]} />
      ) : state === 'asleep' ? (
        <View style={[styles.badge, badge(colors.textMuted)]}>
          <Moon size={size.mark} color={colors.onAccent} fill={colors.onAccent} />
        </View>
      ) : null}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  ring: {
    position: 'absolute',
    top: 0,
    left: 0,
    borderRadius: radii.pill,
    borderColor: colors.agentQuestion
  },
  ringAt: { position: 'absolute', top: 0, left: 0 },
  asleep: { opacity: 0.45 },
  // Bottom right, ringed in the page so it reads as cut out of the avatar.
  badge: {
    position: 'absolute',
    borderRadius: radii.pill,
    alignItems: 'center',
    justifyContent: 'center'
  },
  mark: { color: colors.onAccent, fontWeight: '800' }
}))
