import type { ReactNode } from 'react'
import {
  Pressable,
  Text,
  View,
  type AccessibilityActionEvent,
  type AccessibilityActionInfo
} from 'react-native'
import { Check, ChevronRight, ChevronsUpDown } from 'lucide-react-native'
import { triggerMediumImpact, triggerSelection } from '../../platform/haptics/haptics'
import { feedback, spacing, type, typography } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { useSystemTextScale } from '../../theme/use-system-text-scale'
import { useTitleLine } from '../../theme/use-title-line'
import { MiddleEllipsisText } from '../text/MiddleEllipsisText'

// Imported only through ListGroup, so it shares ListGroup's page chunk.
export const LIST_ROW_PADDING = spacing.lg
export const LIST_LEADING_SLOT = 24
/** Where hairlines start in a group whose rows carry a leading icon, so they line up with the text. */
export const LIST_LEADING_INSET = LIST_ROW_PADDING + LIST_LEADING_SLOT + spacing.md
/** A face or app mark leading a row: agents, people, import sources. */
export const LIST_FACE_SLOT = 32
/** Where hairlines and text start in a group whose rows lead with a face. */
export const LIST_FACE_INSET = LIST_ROW_PADDING + LIST_FACE_SLOT + spacing.md

/** Past this a 180 pt value can leave the title less than one word's width. */
const NARROW_VALUE_TEXT_SCALE = 1.4
// Wrapped, it would break inside the word ("Weekday/s").
const SHORT_WORD = /^\S{1,12}$/

type ListRowProps = {
  title: string
  /** Drawn in place of the title's text, e.g. with a search's matches in bold; `title` stays its label. */
  titleContent?: ReactNode
  /** The title is a sentence (a fact, a message) and wraps rather than cutting off. */
  wrapTitle?: boolean
  /** With wrapTitle, the most lines it wraps to before it cuts off. */
  titleLines?: number
  /** A long title loses its middle; 'email' keeps the name before "@", which tells same-domain accounts apart. */
  titleEllipsis?: 'middle' | 'email'
  subtitle?: string
  /** Drawn in place of the subtitle's text, as `titleContent`. */
  subtitleContent?: ReactNode
  /** The subtitle is code, e.g. a command, and is set in the monospace face. */
  subtitleMono?: boolean
  /** A subtitle that is a status to act on, e.g. "Needs sign-in", in its tone's colour. */
  subtitleColor?: string
  /** A status after the subtitle on its line, in its tone's colour: "Daily at 9 AM · Needs sign-in". */
  subtitleNote?: { text: string; color: string }
  /** A status before the subtitle, in its tone's colour, kept when a long subtitle cuts: "Checks failed · acme-web #482". */
  subtitleLead?: { text: string; color: string }
  /** A muted mark in a fixed-width column before the title, e.g. a step's number. */
  marker?: string
  /** A muted mark inline before the title, e.g. an item's `#35`, so titles keep one start. */
  titlePrefix?: string
  /** Lines the subtitle may take before it cuts; two by default. */
  subtitleLines?: number
  /** A small mark before the subtitle, e.g. the agent a row runs. */
  subtitleIcon?: ReactNode
  /** Richer content under the title, e.g. usage bars or a coloured status line. */
  detail?: ReactNode
  /** The value, accessory and chevron end the title's line (under it when the title is long) and the detail spans the row. */
  fullWidthDetail?: boolean
  /** A slot for an icon or a status dot, 24 pt wide or as wide as its content. */
  leading?: ReactNode
  /** 'firstLine' sits the leading slot on the title's line instead of the row's middle, for rows of three or more lines. */
  leadingAlign?: 'center' | 'firstLine'
  /** The current value in grey, e.g. "This computer". */
  value?: string
  /** Lines the value may take before it cuts; one by default. */
  valueLines?: number
  /** A value that is a status, e.g. "2 failing", in its tone's colour. */
  valueColor?: string
  /** A small mark before the value, e.g. an agent's logo. */
  valueIcon?: ReactNode
  /** A long value gives way instead of a short title. */
  keepTitle?: boolean
  /** Anything after the value: a switch, a badge, a spinner. */
  accessory?: ReactNode
  /** Draws ›: the row pushes another page, or a page inside its sheet. */
  navigates?: boolean
  /** Draws ⇕: the row opens a picker for its value over this page. */
  picker?: boolean
  /** Draws a check: the row is the picked option. */
  selected?: boolean
  /** Lights the row: the page it opens stands beside the list. */
  current?: boolean
  /** A checkbox row that draws its own tick: its state for screen readers. */
  checked?: boolean
  /** A row that shows or hides content under it: its state for screen readers. */
  expanded?: boolean
  destructive?: boolean
  /** An action, not a setting (e.g. "Open sign-in page"): the title in the accent, like Home's "Pair a desktop". */
  accent?: boolean
  /** 'settings' (default) keeps the title at 400; 'content' (an item in a list of things) sets it at 500. */
  emphasis?: 'settings' | 'content'
  /** Uses 14pt title and tabular 14pt value while keeping the row's padding and leading rail. */
  compactText?: boolean
  /** Something new to read: the title at 600. */
  strong?: boolean
  onPress?: () => void
  onLongPress?: () => void
  disabled?: boolean
  /** Working on a press: stops taking taps without the disabled dimming. */
  busy?: boolean
  /** Groups a non-pressable row into one accessible element with `accessibilityLabel`; omit when children carry independent content or controls. */
  accessible?: boolean
  accessibilityLabel?: string
  accessibilityRole?: 'button' | 'link' | 'radio' | 'checkbox' | 'switch'
  /** What a screen reader offers beside the press, e.g. a swipe's action. */
  accessibilityActions?: AccessibilityActionInfo[]
  onAccessibilityAction?: (event: AccessibilityActionEvent) => void
  testID?: string
}

/** One row of a grouped list: 48 pt, or 60 with a subtitle, with a trailing value, chevron, ⇕ or check. */
export function ListRow({
  title,
  titleContent,
  wrapTitle = false,
  titleLines,
  titleEllipsis,
  subtitle,
  subtitleContent,
  subtitleMono = false,
  subtitleColor,
  subtitleNote,
  subtitleLead,
  marker,
  titlePrefix,
  subtitleLines = 2,
  subtitleIcon,
  detail,
  fullWidthDetail = false,
  leading,
  leadingAlign = 'center',
  value,
  valueLines: askedValueLines = 1,
  valueColor,
  valueIcon,
  keepTitle = false,
  accessory,
  navigates = false,
  picker = false,
  selected,
  current = false,
  checked,
  expanded,
  destructive = false,
  accent = false,
  emphasis = 'settings',
  compactText = false,
  strong = false,
  onPress,
  onLongPress,
  disabled = false,
  busy = false,
  accessible,
  accessibilityLabel,
  accessibilityRole,
  accessibilityActions,
  onAccessibilityAction,
  testID
}: ListRowProps) {
  const colors = useMobileColors()
  const listRowStyles = useThemedStyles(listRowStylesSheet)
  // Larger text wraps rather than cutting off what fits at the normal size.
  const textScale = useSystemTextScale()
  const titleLine = useTitleLine()
  const fewestLines = textScale > 1 ? 2 : 1
  const valueLines = Math.max(askedValueLines, fewestLines)
  const inertState = { disabled: disabled || busy, ...(busy && { busy }) }
  const rowStyle = [
    listRowStyles.row,
    subtitle !== undefined && listRowStyles.rowTwoLine,
    disabled && listRowStyles.disabled
  ]
  const titleStyle = [
    listRowStyles.title,
    compactText && listRowStyles.titleCompact,
    emphasis === 'content' && listRowStyles.titleContent,
    strong && listRowStyles.titleStrong,
    destructive && listRowStyles.titleDestructive,
    accent && listRowStyles.titleAccent
  ]
  const titleText =
    titleEllipsis && !wrapTitle && titlePrefix === undefined ? (
      <MiddleEllipsisText style={titleStyle} text={title} email={titleEllipsis === 'email'} />
    ) : (
      <Text style={titleStyle} numberOfLines={wrapTitle ? titleLines : fewestLines}>
        {titlePrefix !== undefined ? (
          <Text style={listRowStyles.titlePrefix}>{`${titlePrefix} `}</Text>
        ) : null}
        {titleContent ?? title}
      </Text>
    )
  const trailing = (
    <>
      {value !== undefined ? (
        <WithIcon icon={valueIcon} shrink>
          <Text
            style={[
              listRowStyles.value,
              valueLines > 1 && listRowStyles.valueWrapped,
              textScale > NARROW_VALUE_TEXT_SCALE &&
                valueIcon === undefined &&
                !SHORT_WORD.test(value) &&
                listRowStyles.valueNarrow,
              compactText && listRowStyles.valueCompact,
              valueColor !== undefined && { color: valueColor }
            ]}
            numberOfLines={valueLines}
          >
            {value}
          </Text>
        </WithIcon>
      ) : null}
      {accessory}
      {selected ? <Check size={17} color={colors.textPrimary} strokeWidth={2.4} /> : null}
      {selected === false ? <View style={listRowStyles.checkSpace} /> : null}
      {navigates ? <ChevronRight size={15} color={colors.textMuted} strokeWidth={2.2} /> : null}
      {picker ? <ChevronsUpDown size={14} color={colors.textMuted} strokeWidth={2.2} /> : null}
    </>
  )
  const main = (
    <View style={[listRowStyles.main, keepTitle && listRowStyles.mainKept]}>
      {fullWidthDetail ? (
        <View style={listRowStyles.titleLine}>
          <View style={listRowStyles.titleLineTitle}>{titleText}</View>
          <View style={listRowStyles.titleLineTrailing}>{trailing}</View>
        </View>
      ) : (
        titleText
      )}
      {subtitle !== undefined ? (
        <WithIcon icon={subtitleIcon}>
          <Text
            style={[
              listRowStyles.subtitle,
              subtitleMono && listRowStyles.subtitleMono,
              subtitleColor !== undefined && { color: subtitleColor }
            ]}
            numberOfLines={subtitleLines}
          >
            {subtitleLead ? (
              <>
                <Text style={{ color: subtitleLead.color }}>{subtitleLead.text}</Text>
                {' · '}
              </>
            ) : null}
            {subtitleContent ?? subtitle}
            {subtitleNote ? (
              <Text style={{ color: subtitleNote.color }}>{` · ${subtitleNote.text}`}</Text>
            ) : null}
          </Text>
        </WithIcon>
      ) : null}
      {detail}
    </View>
  )
  const content = (
    <>
      {leading !== undefined ? (
        <View
          style={[
            listRowStyles.leading,
            leadingAlign === 'firstLine' && [listRowStyles.leadingTop, titleLine]
          ]}
        >
          {leading}
        </View>
      ) : null}
      {marker !== undefined ? (
        <View style={listRowStyles.marked}>
          <Text style={[listRowStyles.title, listRowStyles.marker]} numberOfLines={1}>
            {marker}
          </Text>
          {main}
        </View>
      ) : (
        main
      )}
      {fullWidthDetail ? null : trailing}
    </>
  )
  if (onPress === undefined) {
    return (
      <View
        style={rowStyle}
        accessible={accessible}
        accessibilityLabel={accessible ? accessibilityLabel : undefined}
        accessibilityState={accessible && disabled ? { disabled: true } : undefined}
        accessibilityActions={accessible ? accessibilityActions : undefined}
        onAccessibilityAction={accessible ? onAccessibilityAction : undefined}
        testID={testID}
      >
        {content}
      </View>
    )
  }
  return (
    <Pressable
      onPress={() => {
        // Picking a new option ticks; re-tapping the picked one or opening a screen doesn't.
        if (selected === false || checked !== undefined) {
          triggerSelection()
        }
        onPress()
      }}
      onLongPress={
        onLongPress
          ? () => {
              triggerMediumImpact()
              onLongPress()
            }
          : undefined
      }
      delayLongPress={onLongPress ? 400 : undefined}
      disabled={inertState.disabled}
      accessibilityRole={accessibilityRole ?? (selected === undefined ? 'button' : 'radio')}
      accessibilityActions={accessibilityActions}
      onAccessibilityAction={onAccessibilityAction}
      accessibilityLabel={
        accessibilityLabel ??
        defaultAccessibilityLabel(title, subtitle, subtitleLead, subtitleNote, value)
      }
      accessibilityState={
        selected === undefined
          ? {
              ...inertState,
              ...(checked !== undefined && { checked }),
              ...(expanded !== undefined && { expanded }),
              ...(current && { selected: true })
            }
          : { ...inertState, checked: selected, selected }
      }
      // The page reads only the aria form.
      aria-checked={selected ?? checked}
      aria-current={current || undefined}
      aria-expanded={expanded}
      testID={testID}
      style={({ pressed }) => [...rowStyle, (pressed || current) && listRowStyles.pressed]}
    >
      {content}
    </Pressable>
  )
}

function defaultAccessibilityLabel(
  title: string,
  subtitle: string | undefined,
  subtitleLead: { text: string } | undefined,
  subtitleNote: { text: string } | undefined,
  value: string | undefined
): string {
  let secondLine = typeof subtitle === 'string' ? subtitle.trim() : ''
  if (typeof subtitle === 'string' && (subtitleLead || subtitleNote)) {
    secondLine = [subtitleLead?.text, subtitle, subtitleNote?.text]
      .map((part) => (typeof part === 'string' ? part.trim() : ''))
      .filter(Boolean)
      .join(', ')
  }
  if (!secondLine) {
    return value ? `${title}, ${value}` : title
  }
  return [title, secondLine, value].filter(Boolean).join(', ')
}

function WithIcon({
  icon,
  shrink = false,
  children
}: {
  icon: ReactNode
  shrink?: boolean
  children: ReactNode
}) {
  const listRowStyles = useThemedStyles(listRowStylesSheet)
  if (icon === undefined || icon === null) {
    return <>{children}</>
  }
  return (
    <View style={[listRowStyles.withIcon, shrink && listRowStyles.shrink]}>
      {icon}
      {children}
    </View>
  )
}

const listRowStylesSheet = themedStyleSheet((colors) => ({
  row: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: LIST_ROW_PADDING,
    paddingVertical: spacing.sm
  },
  rowTwoLine: { minHeight: 60 },
  // A translucent wash: bgRaised matches sheetGroup in dark, so it would not show.
  pressed: { backgroundColor: colors.translucentFill },
  disabled: { opacity: feedback.disabledOpacity },
  leading: { minWidth: LIST_LEADING_SLOT, alignItems: 'center', justifyContent: 'center' },
  leadingTop: { alignSelf: 'flex-start' },
  main: { flex: 1, minWidth: 0, gap: 2 },
  // Wraps so a title too long for the line pushes the trailing status under it, not beside it.
  titleLine: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    columnGap: spacing.md
  },
  titleLineTitle: { flexShrink: 1, minWidth: 0 },
  titleLineTrailing: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    marginLeft: 'auto',
    flexShrink: 1,
    minWidth: 0
  },
  mainKept: { flexShrink: 0, flexBasis: 'auto' },
  marked: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'flex-start' },
  marker: {
    minWidth: 48,
    paddingRight: spacing.sm,
    color: colors.textMuted,
    fontVariant: ['tabular-nums']
  },
  // Set, or a Hebrew or Arabic name would leave its row's start and its second line.
  title: {
    ...type.rowTitle,
    fontWeight: '400',
    color: colors.textPrimary,
    textAlign: 'left'
  },
  titleCompact: { fontSize: type.chatRow.fontSize, lineHeight: type.chatRow.lineHeight },
  titleContent: { fontWeight: '500' },
  titlePrefix: { color: colors.textMuted, fontVariant: ['tabular-nums'] },
  titleStrong: { fontWeight: '600' },
  titleDestructive: { color: colors.statusRed },
  titleAccent: { color: colors.accentBlue },
  subtitle: {
    ...type.rowSubtitle,
    color: colors.textSecondary,
    textAlign: 'left',
    flexShrink: 1
  },
  subtitleMono: { fontFamily: typography.monoFamily },
  value: { ...type.rowValue, color: colors.textSecondary, flexShrink: 1, maxWidth: 180 },
  valueWrapped: { textAlign: 'right' },
  valueNarrow: { maxWidth: '40%' },
  valueCompact: {
    fontSize: type.chatRow.fontSize,
    lineHeight: type.chatRow.lineHeight,
    fontVariant: ['tabular-nums']
  },
  checkSpace: { width: 17 },
  withIcon: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs, minWidth: 0 },
  shrink: { flexShrink: 1 }
}))
