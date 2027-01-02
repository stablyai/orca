// Something that happened, as one quiet line: who or what, a few words, and when. A worker's mail, an
// automation's run, another bot's answer and a finished card all read the same; a tap opens the rest.
import { createContext, useContext, type ReactNode } from 'react'
import { Pressable, Text, View } from 'react-native'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { feedback, pressedStyle, spacing } from '../../../../theme/mobile-theme'
import {
  chatMetaType,
  chatRowType,
  TRANSCRIPT_GLYPH_SLOT,
  TRANSCRIPT_TEXT_INDENT,
  TURN_LINE_HEIGHT,
  turnLineHit
} from '../messages/mobile-native-chat-message-styles'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'

/** Set by a sheet that lists rows: a row's detail goes under its title and this time at its end. Null in the chat.
 *  `failed`: the detail says what went wrong, so it wraps, in the warning's colour. */
export const MobileNativeChatListedTimeContext = createContext<{
  short: string
  full: string
  failed: boolean
} | null>(null)

type MobileNativeChatNotificationRowProps = {
  /** A logo, a face or a glyph at NOTIFICATION_MARK size, in the glyph slot. */
  leading: ReactNode
  /** How many messages the row stands for ("12 messages"), after a one-line preview. A list leaves it out. */
  countLabel?: string
  title: string
  preview?: string | null
  /** What went wrong in it, after the preview: the only colour a line has besides its glyph. */
  warning?: ReactNode
  /** A time, or a state where the time goes ("Not taken yet"). */
  trailing?: string | null
  /** The line's one fix, where the time goes. */
  action?: { label: string; onPress: () => void; disabled?: boolean } | null
  /** Not taken yet, or waiting: the row is quieter. */
  dimmed?: boolean
  /** A whole sentence that wraps, rather than a line cut to fit. */
  wraps?: boolean
  onPress?: () => void
  /** Only beside `onPress`: a row with a long press alone would have no way in by keyboard. */
  onLongPress?: () => void
  accessibilityLabel?: string
  accessibilityLiveRegion?: 'polite'
  fontScale: number
  testID?: string
}

export function MobileNativeChatNotificationRow({
  leading,
  countLabel,
  title,
  preview,
  warning,
  trailing,
  action,
  dimmed = false,
  wraps = false,
  onPress,
  onLongPress,
  accessibilityLabel,
  accessibilityLiveRegion,
  fontScale,
  testID
}: MobileNativeChatNotificationRowProps): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const listed = useContext(MobileNativeChatListedTimeContext)
  const rowType = chatRowType(fontScale)
  // The time takes the row's end in a list, so a state there gets its own line, where it is never cut.
  const end = listed ? listed.short : trailing
  const label =
    accessibilityLabel ??
    // A warning drawn by a component is read out as drawn.
    (warning && typeof warning !== 'string'
      ? undefined
      : [title, countLabel, preview, warning, trailing].filter(Boolean).join(', '))
  return (
    <View style={[styles.line, wraps && Boolean(action) && styles.lineWrapping]} testID={testID}>
      <Pressable
        accessibilityRole={onPress ? 'button' : undefined}
        // Some rows' own labels already say the time.
        accessibilityLabel={
          listed && label && !label.includes(listed.full) ? `${label}, ${listed.full}` : label
        }
        accessibilityLiveRegion={accessibilityLiveRegion}
        disabled={!onPress}
        onPress={onPress}
        onLongPress={onLongPress}
        accessibilityActions={
          onPress && onLongPress
            ? [{ name: 'longpress', label: t('chat.message.moreActions', 'More actions') }]
            : undefined
        }
        onAccessibilityAction={(event) => {
          if (event.nativeEvent.actionName === 'longpress') {
            onLongPress?.()
          }
        }}
        style={({ pressed }) => [
          styles.row,
          wraps && styles.wrapping,
          wraps && Boolean(action) && styles.rowWithAction,
          listed && styles.listed,
          listed && !trailing && !preview && !warning && styles.listedOneLine,
          pressed && onPress && pressedStyle
        ]}
      >
        <View
          style={[
            styles.glyph,
            (wraps || listed) && { height: rowType.lineHeight },
            dimmed && styles.dimmed
          ]}
        >
          {leading}
        </View>
        {listed ? (
          <ListedWords
            styles={styles}
            rowType={rowType}
            title={title}
            state={trailing}
            preview={preview}
            warning={warning}
            failed={listed.failed}
            dimmed={dimmed}
            fontScale={fontScale}
          />
        ) : countLabel ? (
          <CountedWords {...{ title, preview, countLabel, dimmed, fontScale }} />
        ) : (
          <Text
            numberOfLines={wraps ? (onPress ? 3 : undefined) : 1}
            style={[styles.words, rowType]}
          >
            <Text style={dimmed ? undefined : styles.title}>{title}</Text>
            {preview ? `${WORD_GAP}${preview}` : null}
            {warning ? (
              <>
                {' · '}
                <Text style={styles.warning}>{warning}</Text>
              </>
            ) : null}
          </Text>
        )}
        {end ? (
          <Text
            style={[
              styles.trailing,
              chatMetaType(fontScale),
              // The title's line height, so it sits on the title's first line.
              listed && [styles.listedTime, { lineHeight: rowType.lineHeight }]
            ]}
          >
            {end}
          </Text>
        ) : null}
      </Pressable>
      {action ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={action.label}
          hitSlop={{ top: 12, bottom: 12, left: 8, right: 8 }}
          disabled={action.disabled}
          accessibilityState={{ disabled: action.disabled === true }}
          onPress={action.onPress}
          style={({ pressed }) => [
            wraps && styles.actionWrapped,
            action.disabled && styles.dimmed,
            pressed && !action.disabled && pressedStyle
          ]}
        >
          <Text style={[styles.action, wraps && styles.actionTextWrapped, chatMetaType(fontScale)]}>
            {action.label}
          </Text>
        </Pressable>
      ) : null}
    </View>
  )
}

/** One line of who, a preview and how many. Words that don't fit wrap below the line, which clips
 *  them: the count goes first, then the preview, so neither ever cuts the name. */
function CountedWords({
  title,
  preview,
  countLabel,
  dimmed,
  fontScale
}: Pick<
  MobileNativeChatNotificationRowProps,
  'title' | 'preview' | 'countLabel' | 'dimmed' | 'fontScale'
>): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const rowType = chatRowType(fontScale)
  return (
    <View style={styles.counted}>
      {/* Holds one line's height at any text size, the system's included. */}
      <Text style={rowType} selectable={false} aria-hidden>
        {'\u200b'}
      </Text>
      <View style={styles.countedLine}>
        <Text
          numberOfLines={1}
          style={[dimmed ? styles.listedDetail : styles.title, styles.countedTitle, rowType]}
        >
          {title}
        </Text>
        <View style={styles.countedPreview}>
          <Text numberOfLines={1} style={[styles.listedDetail, rowType]}>
            {preview}
          </Text>
        </View>
        <Text numberOfLines={1} style={[styles.trailing, chatMetaType(fontScale)]}>
          {countLabel}
        </Text>
      </View>
    </View>
  )
}

/** A listed row's words: its title, then a state such as "Not taken yet", then its detail. */
function ListedWords({
  styles,
  rowType,
  title,
  state,
  preview,
  warning,
  failed,
  dimmed,
  fontScale
}: Pick<
  MobileNativeChatNotificationRowProps,
  'title' | 'preview' | 'warning' | 'dimmed' | 'fontScale'
> & {
  styles: ReturnType<typeof stylesSheet.resolve>
  rowType: ReturnType<typeof chatRowType>
  state?: string | null
  failed: boolean
}): React.JSX.Element {
  return (
    <View style={styles.listedWords}>
      <Text numberOfLines={2} style={[dimmed ? styles.listedDetail : styles.title, rowType]}>
        {title}
      </Text>
      {state ? <Text style={[styles.listedDetail, chatMetaType(fontScale)]}>{state}</Text> : null}
      {preview || warning ? (
        <Text
          numberOfLines={failed || warning ? undefined : 1}
          style={[styles.listedDetail, failed && styles.warning, chatMetaType(fontScale)]}
        >
          {preview}
          {preview && warning ? ' · ' : null}
          {warning ? <Text style={styles.warning}>{warning}</Text> : null}
        </Text>
      ) : null}
    </View>
  )
}

/** Between a name and the quiet words after it: a page collapses plain spaces to one. */
export const WORD_GAP = '\u00a0 '

/** What a row's leading logo, face or glyph is drawn at, inside the transcript's glyph slot. */
export const NOTIFICATION_MARK = 16

const COUNTED_PREVIEW_MIN = 72

const stylesSheet = themedStyleSheet((colors) => ({
  line: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  lineWrapping: { flexWrap: 'wrap', rowGap: spacing.xs },
  row: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    // The words start on the transcript's text column, as every other row's do.
    gap: TRANSCRIPT_TEXT_INDENT - TRANSCRIPT_GLYPH_SLOT,
    ...turnLineHit
  },
  rowWithAction: { flexBasis: 200 },
  wrapping: {
    alignItems: 'flex-start',
    minHeight: TURN_LINE_HEIGHT,
    marginVertical: 0,
    paddingVertical: spacing.xsm
  },
  // At least 44 pt on its own, so no target reaches into the next row's.
  listed: {
    alignItems: 'flex-start',
    flexWrap: 'wrap',
    rowGap: 0,
    marginVertical: 0,
    paddingVertical: spacing.sm
  },
  listedOneLine: { paddingVertical: spacing.md },
  // Large text that would leave the words less than this puts the time under them.
  listedWords: { flexGrow: 1, flexShrink: 1, flexBasis: 140, minWidth: 0, gap: spacing.xxs },
  listedTime: { marginStart: 'auto', paddingStart: spacing.xs },
  listedDetail: { color: colors.textMuted },
  dimmed: { opacity: feedback.pressedOpacity },
  glyph: { width: TRANSCRIPT_GLYPH_SLOT, alignItems: 'center', justifyContent: 'center' },
  words: { flex: 1, minWidth: 0, color: colors.textMuted },
  counted: { flex: 1, minWidth: 0, flexDirection: 'row', overflow: 'hidden' },
  // No height of its own, so words that wrap fall outside the line.
  countedLine: {
    flex: 1,
    height: 0,
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    columnGap: spacing.sm
  },
  countedTitle: { flexShrink: 1, maxWidth: '100%' },
  // Shown only with room for a few words, and then it fills the line.
  countedPreview: { width: 0, minWidth: COUNTED_PREVIEW_MIN, flexGrow: 1 },
  title: { color: colors.chatForegroundStrong },
  warning: { color: colors.statusAmberText },
  trailing: { color: colors.textMuted, fontVariant: ['tabular-nums'] },
  action: { color: colors.textPrimary, fontWeight: '500' },
  actionWrapped: { marginLeft: 'auto', flexShrink: 1, maxWidth: '100%' },
  actionTextWrapped: { textAlign: 'right' }
}))
