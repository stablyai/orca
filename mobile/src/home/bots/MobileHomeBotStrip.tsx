import { memo } from 'react'
import { Pressable, ScrollView, Text, View } from 'react-native'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { triggerMediumImpact } from '../../platform/haptics/haptics'
import { mobileBotRowActions } from '../../bots/mobile-bot-row-actions'
import { radii, spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import type { HomeBotRow } from './home-bot-row-views'
import { homeBotRowSettings } from './home-bot-row-settings'
import { botFaceState, MobileHomeBotFace } from './MobileHomeBotFace'
import type { BotFaceState } from '../../bots/BotFace'

const AVATAR = 54
const RING = 64

// Stand-ins never reorder; they only fill in the strip's room.
const PLACEHOLDER_KEYS = ['a', 'b', 'c', 'd', 'e', 'f']

/** Feed's top strip: every bot and room, asks first as Home sorts them, each with its state on its avatar. */
export const MobileHomeBotStrip = memo(function MobileHomeBotStrip(props: {
  rows: readonly HomeBotRow[]
  onOpen: (row: HomeBotRow, paneKey?: string) => void
  /** Shows Feed's menu with a bot's settings. */
  onLongPress?: (row: HomeBotRow) => void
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
          state={botFaceState(row, props.askingBotIds)}
          onOpen={props.onOpen}
          onLongPress={props.onLongPress}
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
  state: BotFaceState
  onOpen: (row: HomeBotRow, paneKey?: string) => void
  onLongPress?: (row: HomeBotRow) => void
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const { row, state, onLongPress } = props
  const stateWord = {
    ask: t('agents.sections.needsYou', 'Needs you'),
    work: t('agents.sections.working', 'Working'),
    new: t('agents.list.unread', 'Unread'),
    asleep: row.offline ? t('agents.sections.offline', 'Offline') : t('bots.row.paused', 'Paused'),
    idle: null
  }[state]
  // As the Bots tab's rows: its settings in Feed's menu, and as a screen reader action.
  const onSettings = homeBotRowSettings(row, true, props.onOpen)
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[row.title, stateWord].filter(Boolean).join(', ')}
      {...mobileBotRowActions(
        undefined,
        `${row.title}, ${t('bots.sheet.settings', 'Settings')}`,
        onSettings
      )}
      onPress={() => props.onOpen(row)}
      onLongPress={
        onSettings && onLongPress
          ? () => {
              triggerMediumImpact()
              onLongPress(row)
            }
          : undefined
      }
      delayLongPress={400}
      style={({ pressed }) => [styles.tile, pressed && styles.pressed]}
    >
      <MobileHomeBotFace row={row} state={state} size="strip" />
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
