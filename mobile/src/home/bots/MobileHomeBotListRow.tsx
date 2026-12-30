import { Pin, Users } from 'lucide-react-native'
import { memo } from 'react'
import { Pressable, Text, View } from 'react-native'
import { intlLocaleFor } from '../../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../../i18n/use-mobile-translation'
import { spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { areStructurallyEqual } from '../../worktree/catalog/structural-equality'
import type { HomeBotRow } from './home-bot-rows'
import { homeBotPreview } from './home-bot-row-views'
import { MobileHomeBotFace } from './MobileHomeBotFace'
import { BOT_LANE, type BotFaceState } from '../../bots/avatars/BotFace'
import { useHomeBotRowLimit } from './MobileHomeBotRow'
import { pinPlaceLabel, pinRowProps, type PinnableProps } from './use-home-bot-pins'
import { HomeBotNeedsYouBadge, HomeBotNeedsYouButton, needsYouLabel } from './HomeBotNeedsYouBadge'

/** How far an open folder's panel stands in from the page's edge. Its rows give that much padding back,
 *  so pictures, names and counts keep one column inside it and out. */
export const FOLDER_PANEL_INSET = spacing.sm
export const FOLDER_ROW_PADDING = spacing.lg - FOLDER_PANEL_INSET
/** Where a row's words start inside the panel. */
export const FOLDER_TEXT_INSET = FOLDER_ROW_PADDING + BOT_LANE + spacing.md

/** What a bot asks first, how many more asks it has, and what opens them. */
export type HomeBotAskLine = {
  text: string
  more: number
  onPress: () => void
}

/**
 * A bot or room in the Bots tab, shaped like the Threads rows: its face with its state,
 * the name, and one muted line (what it last did) with the time on the right, or how many wait on you.
 */
function HomeBotListRowComponent(props: {
  row: HomeBotRow
  state: BotFaceState
  ask?: HomeBotAskLine
  /** How many things wait on the owner; its count takes the time's place. */
  waiting: number
  /** Another row has the same name on another computer, so its line names its own. */
  nameComputer?: boolean
  /** In an open folder's panel, whose colour its picture's ring takes. */
  inFolder?: boolean
  place?: PinnableProps['place']
  onPin: PinnableProps['onPin']
  onOpen: (row: HomeBotRow, paneKey?: string) => void
}) {
  const t = useMobileTranslation()
  const intlLocale = intlLocaleFor(useMobileUiLocale())
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const { row, state, ask, waiting } = props
  const { limitText, previewPaneKey } = useHomeBotRowLimit(row)
  // Its count says how many wait, so the line says what it last did, else what it asks first.
  const onlyCounts = waiting > 0 && row.kind === 'bot' && row.line?.kind === 'needYouElsewhere'
  const said = limitText ?? ((onlyCounts ? '' : homeBotPreview(row, t, intlLocale)) || ask?.text)
  // A shared agent runs on its owner's computer, so its line names none. Any other row with nothing to
  // say names its own: a second line that came later would move the name.
  const line =
    (props.nameComputer || row.offline || !said) && row.kind !== 'shared'
      ? [row.hostLabel, said].filter(Boolean).join(' · ')
      : said
  const age = waiting > 0 ? null : row.age
  const asleep = state === 'asleep'
  return (
    <View style={styles.cell}>
      <Pressable
        {...pinRowProps(row.key, props, t)}
        accessibilityRole="button"
        accessibilityLabel={[
          row.title,
          line,
          waiting > 0 ? needsYouLabel(waiting, t) : null,
          age,
          state === 'new' ? t('bots.chats.unread', 'Unread') : null,
          pinPlaceLabel(props.place, t)
        ]
          .filter(Boolean)
          .join(', ')}
        onPress={() => props.onOpen(row, previewPaneKey)}
        style={({ pressed }) => [
          styles.row,
          props.inFolder && styles.rowInFolder,
          pressed && styles.pressed
        ]}
      >
        <MobileHomeBotFace
          row={row}
          state={state}
          size="row"
          stopped={limitText !== null}
          surface={props.inFolder ? colors.composerSurface : undefined}
        />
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
            {props.place ? <Pin size={14} color={colors.textMuted} /> : null}
          </View>
          <View style={styles.subLine}>
            <Text numberOfLines={1} style={styles.sub}>
              {line}
            </Text>
            <View style={styles.fill} />
            {age ? <Text style={styles.age}>{age}</Text> : null}
          </View>
        </View>
        {waiting > 0 && !ask ? <HomeBotNeedsYouBadge count={waiting} /> : null}
      </Pressable>
      {waiting > 0 && ask ? (
        <HomeBotNeedsYouButton
          name={row.title}
          count={waiting}
          edge={props.inFolder ? FOLDER_ROW_PADDING : spacing.lg}
          onPress={ask.onPress}
        />
      ) : null}
    </View>
  )
}

// Each host refresh rebuilds the row objects, including bots whose data stayed the same.
export const MobileHomeBotListRow = memo(HomeBotListRowComponent, areStructurallyEqual)

const stylesSheet = themedStyleSheet((colors) => ({
  cell: { flexDirection: 'row' },
  row: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    minHeight: 62
  },
  rowInFolder: { paddingHorizontal: FOLDER_ROW_PADDING },
  pressed: { backgroundColor: colors.translucentFill },
  text: { flex: 1, minWidth: 0 },
  titleLine: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  // 400 at rest, 500 when it asks or finished unread, as the Sessions rows.
  title: { ...type.rowTitle, flexShrink: 1, fontWeight: '400', color: colors.textPrimary },
  strong: { fontWeight: '500' },
  titleAsleep: { color: colors.textSecondary },
  subLine: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: spacing.sm,
    minHeight: type.rowSubtitle.lineHeight,
    marginTop: spacing.xxs
  },
  sub: { ...type.rowSubtitle, flexShrink: 1, maxWidth: '80%', color: colors.textMuted },
  fill: { flex: 1 },
  age: { ...type.meta, flexShrink: 0, color: colors.textMuted, fontVariant: ['tabular-nums'] }
}))
