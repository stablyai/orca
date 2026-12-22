import { Gauge, Moon } from 'lucide-react-native'
import { Text, View } from 'react-native'
import { WorkingRing } from '../../agents/presentation/AgentStateDot'
import { mobileBotAvatarSource } from '../../bots/host-bot-row-facts'
import { MobileBotAvatar } from '../../bots/MobileBotAvatar'
import { MobileBotFaceStack } from '../../bots/MobileBotFaceStack'
import { radii } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import type { HomeBotRow } from './home-bot-row-views'

export type BotFaceState = 'ask' | 'work' | 'new' | 'asleep' | 'idle'

/** What a bot's face says at a glance: it asks you something (it has a Needs you line), it works, it
 *  finished, it sleeps. A room asks when one of its members' chats does. */
export function botFaceState(row: HomeBotRow, askingBotIds: ReadonlySet<string>): BotFaceState {
  if (row.kind === 'bot' ? askingBotIds.has(row.bot.id) : row.dot === 'permission') {
    return 'ask'
  }
  if (row.dot === 'working') {
    return 'work'
  }
  if (row.offline || (row.kind === 'bot' && row.bot.paused)) {
    return 'asleep'
  }
  return row.unread ? 'new' : 'idle'
}

// The Feed strip's large faces and the Bots list's row faces: one look, two sizes.
const SIZES = {
  strip: { ring: 64, avatar: 54, stroke: 2.5, badge: 20, dot: 16, border: 2.5, inset: 2, mark: 11 },
  row: { ring: 40, avatar: 32, stroke: 2, badge: 15, dot: 11, border: 2, inset: -1, mark: 9 }
} as const

/** A bot's or room's round face with its state: an orange ring and "?" when it asks, a turning ring
 *  while it works, a green dot when it finished unread, faded with a moon when asleep. A usage-limit
 *  stop shows the amber gauge instead of a badge. */
export function MobileHomeBotFace(props: {
  row: HomeBotRow
  state: BotFaceState
  size: keyof typeof SIZES
  stopped?: boolean
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const { row, state } = props
  const size = SIZES[props.size]
  const avatar =
    row.kind === 'group' ? (
      <MobileBotFaceStack faces={row.faces} slot={size.avatar} ringColor={colors.groupedPage} />
    ) : (
      <MobileBotAvatar
        avatar={row.kind === 'bot' ? mobileBotAvatarSource(row.bot, row.computerKey) : row.avatar}
        size={size.avatar}
        circular
      />
    )
  const badge = (fill: string, side: number = size.badge) => ({
    width: side,
    height: side,
    right: size.inset + (size.badge - side) / 2,
    bottom: size.inset + (size.badge - side) / 2,
    borderWidth: size.border,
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
        <WorkingRing size={size.ring} strokeWidth={size.stroke} style={styles.ringAt} />
      ) : null}
      <View style={state === 'asleep' ? styles.asleep : undefined}>{avatar}</View>
      {props.stopped ? (
        <View style={[styles.badge, badge(colors.groupedPage)]}>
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
    borderColor: colors.groupedPage,
    alignItems: 'center',
    justifyContent: 'center'
  },
  mark: { color: colors.onAccent, fontWeight: '800' }
}))
