import { Pin, Users } from 'lucide-react-native'
import { memo } from 'react'
import { Pressable, Text, View } from 'react-native'
import { intlLocaleFor } from '../../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../../i18n/use-mobile-translation'
import { LitRow } from '../../components/list/LitRow'
import { botHomeWorktreeId } from '../../bots/core/host-bots-read'
import { useIsBeside } from '../../navigation/open-beside'
import { pressedStyle, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { areStructurallyEqual } from '../../worktree/catalog/structural-equality'
import type { HomeBotRow } from './home-bot-rows'
import { homeBotPreview } from './home-bot-row-views'
import { MobileHomeBotFace } from './MobileHomeBotFace'
import { BOT_LANE, type BotFaceState } from '../../bots/avatars/BotFace'
import { useHomeBotRowLimit } from './MobileHomeBotRow'
import { botRowProps, pinPlaceLabel, type PinnableProps } from './use-home-bot-pins'
import { LineageRail } from '../list-style/LineageRail'

/** Where a folder's line runs down its tile's middle. */
export const BOT_RAIL_CENTER = spacing.lg + BOT_LANE / 2
// A folder's bot starts where the folder's name does.
export const NESTED_INSET = spacing.lg + BOT_LANE + spacing.md

/** What a bot asks, as Feed's Needs you says it, and how many more asks it has. */
export type HomeBotAskLine = {
  text: string
  more: number
  /** How long its newest ask has waited. */
  age: string
  onPress: () => void
}

/**
 * A bot or room in the Bots tab, shaped like the Sessions rows: its face with the Feed strip's state,
 * the name, and one muted line (what it asks, else what it last did) with the time on the right.
 */
function HomeBotListRowComponent(props: {
  row: HomeBotRow
  state: BotFaceState
  ask?: HomeBotAskLine
  /** Another row has the same name on another computer, so its line names its own. */
  nameComputer?: boolean
  /** Inside an open folder: indented under its line, which fades out after the last bot. */
  nested?: 'middle' | 'last'
  place?: PinnableProps['place']
  marksPin?: boolean
  onPin: PinnableProps['onPin']
  onOpen: (row: HomeBotRow, paneKey?: string) => void
}) {
  const t = useMobileTranslation()
  const intlLocale = intlLocaleFor(useMobileUiLocale())
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const { row, state, ask } = props
  const { limitText, previewPaneKey } = useHomeBotRowLimit(row, intlLocale)
  // Asks it can't word stay off this list's lines: it says what it last did, not a count.
  const said = ask?.text ?? limitText ?? homeBotPreview(row, t, intlLocale)
  // A shared agent runs on its owner's computer, so its line names none.
  const line =
    (props.nameComputer || row.offline) && row.kind !== 'shared'
      ? [row.hostLabel, said].filter(Boolean).join(' · ')
      : said
  const more = ask && ask.more > 0 ? `+${ask.more}` : null
  const age = ask?.age ?? row.age
  const beside = useIsBeside(
    row.pairedHostId,
    row.kind === 'bot' ? botHomeWorktreeId(row.bot) : row.kind === 'group' ? row.group.id : row.key
  )
  const asleep = state === 'asleep'
  const pending = row.pending === true && line === ''
  const { onLongPress, ...rowActions } = botRowProps(row, props, t, ask?.onPress)
  return (
    <View style={styles.cell}>
      {props.nested ? (
        <LineageRail depth={1} fades={props.nested === 'last'} center={BOT_RAIL_CENTER} />
      ) : null}
      <Pressable
        {...rowActions}
        onLongPress={onLongPress}
        accessibilityRole="button"
        accessibilityLabel={[
          row.title,
          pending ? t('common.loading', 'Loading…') : line,
          more,
          age,
          state === 'new' ? t('bots.chats.unread', 'Unread') : null,
          pinPlaceLabel(props.place, t)
        ]
          .filter(Boolean)
          .join(', ')}
        aria-current={beside || undefined}
        // The line of an asking bot names its ask, not the chat it last spoke in.
        onPress={() => props.onOpen(row, ask ? undefined : previewPaneKey)}
        style={({ pressed }) => [
          styles.row,
          props.nested && { paddingLeft: NESTED_INSET },
          pressed && styles.pressed
        ]}
      >
        {beside ? <LitRow /> : null}
        <MobileHomeBotFace row={row} state={state} size="row" stopped={limitText !== null} />
        <View style={styles.text}>
          <View style={styles.titleLine}>
            <Text
              numberOfLines={1}
              style={[
                styles.title,
                (state === 'ask' || state === 'new') && styles.strong,
                asleep && styles.titleAsleep
              ]}
            >
              {row.title}
            </Text>
            {row.kind === 'shared' ? (
              <Users size={14} color={colors.textMuted} accessibilityLabel={row.preview} />
            ) : null}
            {props.marksPin && props.place ? <Pin size={14} color={colors.textMuted} /> : null}
          </View>
          <View style={styles.subLine}>
            {ask ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={[line, more].filter(Boolean).join(', ')}
                onPress={ask.onPress}
                onLongPress={onLongPress}
                style={({ pressed }) => [styles.ask, pressed && pressedStyle]}
              >
                <Text numberOfLines={1} style={styles.askText}>
                  {line}
                </Text>
                {more ? <Text style={styles.more}>{more}</Text> : null}
              </Pressable>
            ) : (
              <Text numberOfLines={1} style={styles.sub}>
                {line}
              </Text>
            )}
            {pending ? <View style={styles.pendingLine} /> : null}
            <View style={styles.fill} />
            {age ? <Text style={styles.age}>{age}</Text> : null}
          </View>
        </View>
      </Pressable>
    </View>
  )
}

// Each host refresh rebuilds the row objects, including bots whose data stayed the same.
export const MobileHomeBotListRow = memo(HomeBotListRowComponent, areStructurallyEqual)

const stylesSheet = themedStyleSheet((colors) => ({
  // Opaque, so the folder's line shows only where it's drawn.
  cell: { backgroundColor: colors.groupedPage },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    minHeight: 62
  },
  pressed: { backgroundColor: colors.translucentFill },
  text: { flex: 1, minWidth: 0 },
  // Over the ask's touch area, so the name always opens the bot.
  titleLine: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs, zIndex: 1 },
  // 400 at rest, 500 when it asks or finished unread, as the Sessions rows.
  title: { ...type.rowTitle, flexShrink: 1, fontWeight: '400', color: colors.textPrimary },
  strong: { fontWeight: '500' },
  titleAsleep: { color: colors.textSecondary },
  subLine: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: spacing.sm,
    marginTop: spacing.xxs
  },
  sub: { ...type.rowSubtitle, flexShrink: 1, maxWidth: '80%', color: colors.textMuted },
  // 44 pt to touch, in the line's own height.
  ask: {
    flexShrink: 1,
    maxWidth: '88%',
    minWidth: 44,
    minHeight: 44,
    marginVertical: (type.rowSubtitle.lineHeight - 44) / 2,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm
  },
  askText: { ...type.rowSubtitle, flexShrink: 1, color: colors.textMuted },
  // The skeleton's line, over the empty text that keeps the row's height at any text size.
  pendingLine: {
    position: 'absolute',
    top: '50%',
    left: 0,
    width: '40%',
    height: 10,
    marginTop: -5,
    borderRadius: 6,
    backgroundColor: colors.translucentFill
  },
  more: { ...type.rowSubtitle, flexShrink: 0, color: colors.textMuted },
  fill: { flex: 1 },
  age: { ...type.meta, flexShrink: 0, color: colors.textMuted, fontVariant: ['tabular-nums'] }
}))
