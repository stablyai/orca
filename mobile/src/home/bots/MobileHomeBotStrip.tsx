import { Moon } from 'lucide-react-native'
import { memo } from 'react'
import { Pressable, ScrollView, Text, View } from 'react-native'
import { WorkingRing } from '../../agents/presentation/AgentStateDot'
import { mobileBotAvatarSource } from '../../bots/host-bot-row-facts'
import { MobileBotAvatar } from '../../bots/MobileBotAvatar'
import { MobileBotFaceStack } from '../../bots/MobileBotFaceStack'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { radii, spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import type { HomeBotRow } from './home-bot-row-views'

const AVATAR = 54
const RING = 64
const RING_STROKE = 2.5

// Stand-ins never reorder; they only fill in the strip's room.
const PLACEHOLDER_KEYS = ['a', 'b', 'c', 'd', 'e', 'f']

type TileState = 'ask' | 'work' | 'new' | 'asleep' | 'idle'

/** What a bot's avatar says at a glance: it asks you something (it has a Needs you row), it works, it
 *  finished, it sleeps. A room asks when one of its members' chats does. */
export function botTileState(row: HomeBotRow, askingBotIds: ReadonlySet<string>): TileState {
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

/** Feed's top strip: every bot and room, asks first as Home sorts them, each with its state on its avatar. */
export const MobileHomeBotStrip = memo(function MobileHomeBotStrip(props: {
  rows: readonly HomeBotRow[]
  onOpen: (row: HomeBotRow) => void
  /** Bots not read yet: grey circles keep the strip's room. */
  placeholders: number
  /** Keeps their room without drawing them, so a quick read never flashes them. */
  placeholdersHidden: boolean
  /** Bots with a row in Needs you: only these show the ask. */
  askingBotIds: ReadonlySet<string>
}) {
  const styles = useThemedStyles(stylesSheet)
  if (props.rows.length === 0 && props.placeholders === 0) {
    return null
  }
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={styles.strip}
    >
      {props.rows.map((row) => (
        <BotTile
          key={row.key}
          row={row}
          state={botTileState(row, props.askingBotIds)}
          onOpen={props.onOpen}
        />
      ))}
      {PLACEHOLDER_KEYS.slice(0, props.placeholders).map((key) => (
        <View key={key} style={[styles.tile, props.placeholdersHidden && styles.hidden]}>
          <View style={styles.slot}>
            <View style={styles.placeholderAvatar} />
          </View>
          <View style={styles.placeholderName} />
        </View>
      ))}
    </ScrollView>
  )
})

const BotTile = memo(function BotTile(props: {
  row: HomeBotRow
  state: TileState
  onOpen: (row: HomeBotRow) => void
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const { row } = props
  const { state } = props
  const avatar =
    row.kind === 'group' ? (
      <MobileBotFaceStack faces={row.faces} slot={AVATAR} ringColor={colors.groupedPage} />
    ) : (
      <MobileBotAvatar
        avatar={row.kind === 'bot' ? mobileBotAvatarSource(row.bot, row.computerKey) : row.avatar}
        size={AVATAR}
        circular
      />
    )
  const stateWord = {
    ask: t('agents.sections.needsYou', 'Needs you'),
    work: t('agents.sections.working', 'Working'),
    new: t('agents.list.unread', 'Unread'),
    asleep: row.offline ? t('agents.sections.offline', 'Offline') : t('bots.row.paused', 'Paused'),
    idle: null
  }[state]
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[row.title, stateWord].filter(Boolean).join(', ')}
      onPress={() => props.onOpen(row)}
      style={({ pressed }) => [styles.tile, pressed && styles.pressed]}
    >
      <View style={styles.slot}>
        {state === 'ask' ? <View style={styles.askRing} /> : null}
        {state === 'work' ? (
          <WorkingRing size={RING} strokeWidth={RING_STROKE} style={styles.ringAt} />
        ) : null}
        <View style={state === 'asleep' ? styles.asleep : undefined}>{avatar}</View>
        {state === 'ask' ? (
          <View style={[styles.badge, styles.askBadge]}>
            <Text style={styles.askMark}>?</Text>
          </View>
        ) : state === 'new' ? (
          <View style={[styles.badge, styles.newBadge]} />
        ) : state === 'asleep' ? (
          <View style={[styles.badge, styles.asleepBadge]}>
            <Moon size={10} color={colors.onAccent} fill={colors.onAccent} />
          </View>
        ) : null}
      </View>
      <Text
        style={[styles.name, (state === 'ask' || state === 'new') && styles.nameStrong]}
        numberOfLines={1}
      >
        {row.title}
      </Text>
    </Pressable>
  )
})

const stylesSheet = themedStyleSheet((colors) => ({
  strip: {
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.sm,
    // Room before Needs you, so the strip and the list read as two things.
    paddingBottom: spacing.lg
  },
  tile: { width: RING + 4, alignItems: 'center' },
  pressed: { opacity: 0.6 },
  slot: { width: RING, height: RING, alignItems: 'center', justifyContent: 'center' },
  ringAt: { position: 'absolute', top: 0, left: 0 },
  askRing: {
    position: 'absolute',
    top: 0,
    left: 0,
    width: RING,
    height: RING,
    borderRadius: radii.pill,
    borderWidth: RING_STROKE,
    borderColor: colors.agentQuestion
  },
  asleep: { opacity: 0.45 },
  // Bottom right, ringed in the page so it reads as cut out of the avatar.
  badge: {
    position: 'absolute',
    right: 2,
    bottom: 2,
    width: 20,
    height: 20,
    borderRadius: radii.pill,
    borderWidth: 2.5,
    borderColor: colors.groupedPage,
    alignItems: 'center',
    justifyContent: 'center'
  },
  askBadge: { backgroundColor: colors.agentQuestion },
  askMark: { color: colors.onAccent, fontSize: 11, lineHeight: 13, fontWeight: '800' },
  newBadge: { width: 16, height: 16, right: 4, bottom: 4, backgroundColor: colors.agentDone },
  asleepBadge: { backgroundColor: colors.textMuted },
  name: {
    fontSize: 12,
    lineHeight: 16,
    marginTop: 5,
    color: colors.textSecondary,
    maxWidth: RING + 4
  },
  nameStrong: { color: colors.textPrimary, fontWeight: '600' },
  hidden: { opacity: 0 },
  placeholderAvatar: {
    width: AVATAR,
    height: AVATAR,
    borderRadius: radii.pill,
    backgroundColor: colors.translucentFill
  },
  placeholderName: {
    width: 40,
    height: 10,
    marginTop: 8,
    borderRadius: 5,
    backgroundColor: colors.translucentFill
  }
}))
